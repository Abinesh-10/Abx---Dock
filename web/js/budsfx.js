// The "earbuds connected" hello, in real 3D, drawn with WebGL and shared by the notch and the phone dock. Nothing is
// loaded: every shape is built here.
//   earbuds     AirPods Pro: the case rises in, its lid opens, the pair lifts straight out and takes one slow turn in
//               studio light. Meshes, built once on first use.
//   headphones  over-ear, ray-marched in a shader.
//   film        if media/airpods.webm is there, earbuds play that ray-traced film instead; the meshes are the fallback.
//               It is made from Apple's own model of AirPods Pro, so it is kept out of git and out of release APKs.
//   BudsFx.kind(name)                → 'buds' | 'over'
//   BudsFx.play(canvas, kind)        → { stop() }   (null when the browser has no WebGL)
(function () {
  const ease = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
  const glide = (t) => { t = Math.min(1, Math.max(0, t)); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(2 - 2 * t, 3) / 2; };
  const spring = (t) => (t <= 0 ? 0 : t >= 1.6 ? 1 : 1 - Math.exp(-5.2 * t) * Math.cos(7.4 * t));
  const mix = (a, b, k) => a + (b - a) * k;

  /* ================= small maths: vectors, quaternions, matrices ================= */
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = (a) => mul(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
  const lerp3 = (a, b, k) => [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
  const qx = (a) => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)], qy = (a) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)], qz = (a) => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
  const qm = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
  const qv = (q, v) => { const t = mul(cross(q, v), 2); return add(add(v, mul(t, q[3])), cross(q, t)); };
  function slerp(a, b, k) {
    let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
    if (d < 0) { b = b.map((x) => -x); d = -d; }
    const th = Math.acos(Math.min(1, d)), s = Math.sin(th);
    const u = s < 1e-4 ? 1 - k : Math.sin((1 - k) * th) / s, v = s < 1e-4 ? k : Math.sin(k * th) / s;
    return a.map((x, i) => x * u + b[i] * v);
  }
  // column-major: scale (x may be negative, which mirrors), then turn, then move
  function model(pos, q, s) {
    const x = qv(q, [s[0], 0, 0]), y = qv(q, [0, s[1], 0]), z = qv(q, [0, 0, s[2]]);
    return new Float32Array([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, pos[0], pos[1], pos[2], 1]);
  }

  /* ================= the bud, as a distance field turned into a smooth mesh ================= */
  // Its own space: outer face +z, stem down, ear tip towards +x. The other bud is this one mirrored.
  const HEAD = [0.02, 0.30, -0.03], TIPDIR = unit([0.80, -0.20, -0.56]);
  const STEM_A = [-0.105, 0.34, 0.055], STEM_B = [-0.120, -0.300, 0.045];
  const smin = (a, b, k) => { const h = Math.min(1, Math.max(0, 0.5 + 0.5 * (b - a) / k, 0)); return mix(b, a, h) - k * h * (1 - h); };
  const egg = (x, y, z, rx, ry, rz) => { const k0 = Math.hypot(x / rx, y / ry, z / rz), k1 = Math.hypot(x / (rx * rx), y / (ry * ry), z / (rz * rz)); return (k0 * (k0 - 1)) / (k1 || 1e-6); };
  function budField(x, y, z) {
    const hx = x - HEAD[0], hy = y - HEAD[1], hz = z - HEAD[2];
    // the head: a smooth egg, leaning a little, swelling towards the ear tip
    const c = Math.cos(0.30), sn = Math.sin(0.30);
    const head = egg(hx * c + hy * sn, -hx * sn + hy * c, hz, 0.285, 0.255, 0.232);
    const swell = egg(hx - TIPDIR[0] * 0.13, hy - TIPDIR[1] * 0.13, hz - TIPDIR[2] * 0.13, 0.19, 0.19, 0.18);
    // the stem: round, a touch flatter front to back, cut off nearly square at the foot
    const ax = STEM_B[0] - STEM_A[0], ay = STEM_B[1] - STEM_A[1], az = STEM_B[2] - STEM_A[2];
    const len = Math.hypot(ax, ay, az), ux = ax / len, uy = ay / len, uz = az / len;
    const px = x - STEM_A[0], py = y - STEM_A[1], pz = z - STEM_A[2];
    const s = px * ux + py * uy + pz * uz;
    const across = Math.hypot(px - ux * s, py - uy * s), deep = Math.abs(pz - uz * s);
    const wide = 0.090, thick = 0.082, round = Math.pow(Math.pow(across / wide, 2.2) + Math.pow(deep / thick, 2.2), 1 / 2.2);
    const end = s > len ? (s - len) / 0.085 : s < 0 ? -s / wide : 0;
    const p = s > len ? 4.5 : 2;
    const stem = (Math.pow(Math.pow(round, p) + Math.pow(end, p), 1 / p) - 1) * thick;
    return smin(smin(head, swell, 0.06), stem, 0.10);
  }

  // surface nets: one vertex in every grid cell the surface crosses, pulled exactly onto it
  function surface(f, lo, hi, cell) {
    const n = [0, 1, 2].map((i) => Math.ceil((hi[i] - lo[i]) / cell) + 1), [nx, ny, nz] = n, step = [1, nx, nx * ny];
    const val = new Float32Array(nx * ny * nz), id = new Int32Array(nx * ny * nz).fill(-1);
    const B = 4, at3 = (i, j, k) => f(lo[0] + i * cell, lo[1] + j * cell, lo[2] + k * cell);
    for (let k0 = 0; k0 < nz; k0 += B) for (let j0 = 0; j0 < ny; j0 += B) for (let i0 = 0; i0 < nx; i0 += B) {
      const middle = at3(i0 + 1.5, j0 + 1.5, k0 + 1.5), far = Math.abs(middle) > cell * 5;        // nowhere near a crossing
      for (let k = k0; k < Math.min(nz, k0 + B); k++) for (let j = j0; j < Math.min(ny, j0 + B); j++) for (let i = i0; i < Math.min(nx, i0 + B); i++)
        val[i + nx * (j + ny * k)] = far ? middle : at3(i, j, k);
    }
    const pos = [], nor = [], ao = [], index = [];
    const grad = (p, e = 0.002) => [f(p[0] + e, p[1], p[2]) - f(p[0] - e, p[1], p[2]), f(p[0], p[1] + e, p[2]) - f(p[0], p[1] - e, p[2]), f(p[0], p[1], p[2] + e) - f(p[0], p[1], p[2] - e)];
    for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const base = i + nx * (j + ny * k);
      let inside = 0;
      for (let c = 0; c < 8; c++) if (val[base + (c & 1) + (c & 2 ? nx : 0) + (c & 4 ? nx * ny : 0)] < 0) inside++;
      if (!inside || inside === 8) continue;
      let sx = 0, sy = 0, sz = 0, count = 0;
      for (let c = 0; c < 8; c++) for (let a = 0; a < 3; a++) {
        if (c & (1 << a)) continue;
        const d = c | (1 << a);
        const va = val[base + (c & 1) + (c & 2 ? nx : 0) + (c & 4 ? nx * ny : 0)], vb = val[base + (d & 1) + (d & 2 ? nx : 0) + (d & 4 ? nx * ny : 0)];
        if (va < 0 === vb < 0) continue;
        const t = va / (va - vb);
        sx += (c & 1) + (a === 0 ? t : 0); sy += (c & 2 ? 1 : 0) + (a === 1 ? t : 0); sz += (c & 4 ? 1 : 0) + (a === 2 ? t : 0); count++;
      }
      let p = [lo[0] + (i + sx / count) * cell, lo[1] + (j + sy / count) * cell, lo[2] + (k + sz / count) * cell];
      const g = unit(grad(p));
      p = sub(p, mul(g, f(p[0], p[1], p[2])));
      const m = unit(grad(p));
      let occ = 0, w = 1;
      for (let s = 1; s <= 4; s++) { const h = 0.035 * s, q = add(p, mul(m, h)); occ += Math.max(0, h - f(q[0], q[1], q[2])) * w; w *= 0.7; }
      id[base] = pos.length / 3;
      pos.push(...p); nor.push(...m); ao.push(Math.max(0.4, 1 - 3.2 * occ));
    }
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const at = [i, j, k], p = i + nx * (j + ny * k);
      for (let a = 0; a < 3; a++) {
        const u = (a + 1) % 3, v = (a + 2) % 3;
        if (at[a] >= n[a] - 1 || !at[u] || !at[v] || at[u] >= n[u] - 1 || at[v] >= n[v] - 1) continue;
        if (val[p] < 0 === val[p + step[a]] < 0) continue;
        const q = [id[p - step[u] - step[v]], id[p - step[v]], id[p], id[p - step[u]]];
        if (q.some((x) => x < 0)) continue;
        index.push(q[0], q[1], q[2], q[0], q[2], q[3]);
      }
    }
    return { pos, nor, uv: new Array((pos.length / 3) * 2).fill(0), ao, index };
  }

  // the silicone tip: a profile spun around the tip's axis, a little wider than it is tall
  function eartip() {
    const O = add(HEAD, mul(TIPDIR, 0.225)), U = unit(cross([0, 1, 0], TIPDIR)), V = cross(TIPDIR, U);
    // [along the axis, radius, how much light gets in, 1 = the mesh inside the opening]
    const P = [[-0.03, 0.115, 0.6, 0], [-0.012, 0.165, 0.8, 0], [0.025, 0.184, 1, 0], [0.075, 0.177, 1, 0], [0.125, 0.150, 1, 0], [0.160, 0.118, 1, 0], [0.176, 0.094, 1, 0],
      [0.172, 0.078, 0.8, 0], [0.152, 0.068, 0.55, 0], [0.128, 0.062, 0.45, 1], [0.124, 0.04, 0.7, 1], [0.123, 0.001, 0.8, 1]];
    const at = (i) => P[Math.max(0, Math.min(P.length - 1, i))];
    const line = [];
    for (let i = 0; i < P.length - 1; i++) for (let s = 0; s < 4; s++) {
      const t = s / 4, a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2);
      line.push([0, 1, 2].map((k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t)).concat(b[3]));
    }
    line.push(P[P.length - 1]);
    const m = { pos: [], nor: [], uv: [], ao: [], index: [] }, around = 72, SQ = 0.88;
    line.forEach((p, i) => {
      const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], dh = b[0] - a[0], dr = b[1] - a[1], l = Math.hypot(dh, dr) || 1;
      for (let j = 0; j <= around; j++) {
        const th = (j / around) * Math.PI * 2, cu = Math.cos(th), cv = Math.sin(th);
        m.pos.push(...add(O, add(mul(TIPDIR, p[0]), add(mul(U, cu * p[1] * SQ), mul(V, cv * p[1])))));
        m.nor.push(...unit(add(mul(TIPDIR, -dr / l), add(mul(U, (cu * dh) / l / SQ), mul(V, (cv * dh) / l)))));
        m.uv.push(p[3], 0); m.ao.push(Math.max(0, Math.min(1, p[2])));
      }
    });
    for (let i = 0; i < line.length - 1; i++) for (let j = 0; j < around; j++) {
      const a = i * (around + 1) + j, b = a + around + 1;
      m.index.push(a, b, a + 1, a + 1, b, b + 1);
    }
    return m;
  }

  /* ================= the case: a wide white pebble with its lid, and the metal hinge ================= */
  const CW = 0.845, DEEP = 0.31;
  const smooth = (v) => { v = Math.min(1, Math.max(0, v)); return v * v * (3 - 2 * v); };
  // The closed case is one smooth pebble; the base and the lid are the two sides of a clean cut across it.
  function pebble(x, y, z) {
    const r = y < -0.15 ? 0.50 : 0.43, edge = 0.23, qx2 = Math.abs(x) - CW + r, qy2 = Math.abs(y + 0.15) - 0.65 + r;
    const flat = Math.min(Math.max(qx2, qy2), 0) + Math.hypot(Math.max(qx2, 0), Math.max(qy2, 0)) - r;
    const a = flat + edge, b = Math.abs(z) - DEEP + edge;
    return Math.min(Math.max(a, b), 0) + Math.hypot(Math.max(a, 0), Math.max(b, 0)) - edge;
  }
  const smax = (a, b, k) => -smin(-a, -b, k);
  const baseField = (x, y, z) => smax(pebble(x, y, z), y + 0.006, 0.022);
  const lidField = (x, y, z) => smax(pebble(x, y, z), 0.006 - y, 0.022);
  const hingeField = (x, y, z) => { const a = Math.max(Math.abs(x) - 0.27, 0); return Math.hypot(a, y - 0.006, z + 0.27) - 0.028; };

  /* ================= the earbuds' shader ================= */
  const MVERT = `
  attribute vec3 aPos, aNor; attribute vec2 aUv; attribute float aAo;
  uniform mat4 uModel; uniform vec3 uCam;
  varying vec3 vP, vN, vL, vLN; varying vec2 vUv; varying float vAo;
  void main() {
    vec4 w = uModel * vec4(aPos, 1.0);
    vP = w.xyz; vN = mat3(uModel[0].xyz, uModel[1].xyz, uModel[2].xyz) * aNor; vL = aPos; vLN = aNor; vUv = aUv; vAo = aAo;
    float depth = uCam.z - w.z;                                       // uCam: width over height, half height seen, distance
    gl_Position = vec4(w.x * uCam.z / (uCam.y * uCam.x), w.y * uCam.z / uCam.y, (depth - uCam.z) * 0.18 * depth, depth);
  }`;
  const MFRAG = `
  precision highp float;
  uniform float uMat, uFade, uSweep, uOpen; uniform vec2 uMirror; uniform vec3 uCam;
  varying vec3 vP, vN, vL, vLN; varying vec2 vUv; varying float vAo;

  float panel(vec3 d, vec3 c, vec2 half_, float soft) {              // a rectangular studio light, seen in a reflection
    float z = dot(d, c); if (z <= 0.0) return 0.0;
    vec3 r = normalize(cross(vec3(0.0, 1.0, 0.0), c)), u = cross(c, r);
    vec2 q = abs(vec2(dot(d, r), dot(d, u)) / z) - half_ + 0.09;
    return 1.0 - smoothstep(-soft, soft, length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.09);
  }
  vec3 studio(vec3 d, float rough) {
    float s = 0.03 + rough * rough * 0.9;
    float cs = cos(uSweep), sn = sin(uSweep); d.xz = mat2(cs, sn, -sn, cs) * d.xz;
    vec3 c = mix(vec3(0.07, 0.072, 0.080), vec3(0.62, 0.64, 0.68), smoothstep(-0.75, 0.85, d.y));
    c *= 1.0 - 0.45 * smoothstep(0.32, 0.0, abs(d.y + 0.12)) * (1.0 - rough);          // the dark horizon that shapes gloss
    c += vec3(2.6) * panel(d, normalize(vec3(-0.52, 0.60, 0.60)), vec2(0.40, 0.22), s) * (1.0 - rough * 0.7);
    c += vec3(1.5) * panel(d, normalize(vec3(0.84, 0.08, 0.54)), vec2(0.07, 0.80), s) * (1.0 - rough * 0.7);
    c += vec3(1.3, 1.45, 1.8) * panel(d, normalize(vec3(-0.90, 0.10, -0.42)), vec2(0.20, 0.70), s) * (1.0 - rough * 0.6);
    c += vec3(1.8) * panel(d, normalize(vec3(0.62, 0.50, -0.60)), vec2(0.34, 0.40), s) * (1.0 - rough * 0.6);
    return c;
  }
  // a pill painted on a surface: distance from a short line in the object's own x and y, below 0 inside
  float pill(vec2 centre, vec2 along, float halfLen, float r) {
    vec2 p = vL.xy - centre, a = normalize(along);
    return length(p - a * clamp(dot(p, a), -halfLen, halfLen)) - r;
  }
  float weave(vec2 p) { return smoothstep(0.1, 0.9, 0.5 + 0.5 * sin(p.x * 520.0) * sin(p.y * 520.0) * 1.6); }
  float oval(vec2 p, vec2 r) { return length(p / r); }

  void main() {
    vec3 N = normalize(vN), V = normalize(vec3(0.0, 0.0, uCam.z) - vP);
    vec3 albedo = vec3(0.80, 0.805, 0.815); float rough = 0.06, f0 = 0.045, ao = vAo, metal = 0.0;
    vec3 glow = vec3(0.0);
    if (uMat < 0.5) {                                                 // the bud: black vents, and the metal foot of the stem
      float vent = 1.0;
      if (vLN.z > 0.05) vent = min(pill(vec2(-0.105, 0.455), vec2(0.34, 0.94), 0.062, 0.031), pill(vec2(0.205, 0.245), vec2(-0.50, 0.86), 0.034, 0.029));
      if (vLN.z < -0.2) vent = pill(vec2(0.03, 0.425), vec2(0.9, 0.42), 0.038, 0.032);
      float inVent = 1.0 - smoothstep(-0.003, 0.003, vent), lip = 1.0 - smoothstep(0.003, 0.010, abs(vent - 0.004));
      albedo = mix(albedo, albedo * 0.62, lip);
      albedo = mix(albedo, vec3(0.006) + vec3(0.040) * weave(vL.xy), inVent);
      rough = mix(rough, 0.45, inVent); f0 = mix(f0, 0.015, inVent);
      if (vL.y < -0.352) { metal = 1.0; rough = 0.20; albedo = vec3(0.60, 0.62, 0.65); }      // the foot: a band of metal
      if (vLN.z > 0.0 && pill(vec2(-0.119, -0.318), vec2(1.0, 0.02), 0.032, 0.011) < 0.0) { metal = 0.0; albedo = vec3(0.05); rough = 0.35; }
    } else if (uMat < 1.5) {                                          // silicone, and the mesh down its opening
      albedo = vec3(0.62, 0.63, 0.65); rough = 0.50; f0 = 0.03;
      if (vUv.x > 0.5) { albedo = vec3(0.035) + vec3(0.16) * weave(vL.yz); rough = 0.6; f0 = 0.015; }
    } else if (uMat < 2.5) {                                          // the case's body
      rough = 0.075;
      if (vLN.y > 0.80 && vL.y > -0.06) {                              // its deck, with the two wells
        float w = min(oval(vec2(abs(vL.x) - 0.40, vL.z + 0.02), vec2(0.29, 0.19)), 2.0);
        albedo *= mix(0.42, 0.92, smoothstep(0.45, 1.15, w)); rough = 0.35;
      }
      if (vLN.z > 0.6) {                                              // the status light
        float d = length(vec2(vL.x, vL.y + 0.215));
        float lit = 1.0 - smoothstep(0.016, 0.022, d);
        albedo = mix(albedo, vec3(0.05, 0.22, 0.08), lit);
        glow = vec3(0.10, 0.95, 0.30) * (lit + 0.20 * (1.0 - smoothstep(0.015, 0.065, d))) * uOpen;
      }
    } else if (uMat < 3.5) {                                          // the lid, with the shallow bowls inside it
      rough = 0.075;
      if (vLN.y < -0.80 && vL.y < 0.09) {
        float w = oval(vec2(abs(vL.x) - 0.40, vL.z), vec2(0.32, 0.22));
        albedo *= mix(mix(0.46, 0.84, smoothstep(-0.5, 0.9, -vL.z / 0.22 + w * w * 0.4)), 0.90, smoothstep(0.88, 1.06, w));
        rough = 0.25;
      }
    } else { metal = 1.0; rough = 0.18; albedo = vec3(0.66, 0.67, 0.70); }             // the hinge

    if (dot(N, V) < 0.0) N = normalize(N - V * (dot(N, V) - 0.02));
    vec3 R = reflect(-V, N);
    float nv = clamp(dot(N, V), 0.0, 1.0);
    float F = f0 + (max(1.0 - rough, f0) - f0) * pow(1.0 - nv, 5.0);
    // soft studio light: a broad key high on the left, a gentle fill, light bounced up from below
    float key = clamp((dot(N, normalize(vec3(-0.50, 0.70, 0.52))) + 0.25) / 1.25, 0.0, 1.0), fill = max(dot(N, normalize(vec3(0.80, 0.05, 0.55))), 0.0);
    float lightIn = 0.21 + 0.26 * (N.y * 0.5 + 0.5) + 0.62 * key * key + 0.20 * fill + 0.07 * max(-N.y, 0.0);
    float shade = mix(1.0, ao, 0.85);
    vec3 col = albedo * lightIn * shade * (1.0 - F * 0.6) + studio(R, rough) * F * shade;
    if (metal > 0.5) col = albedo * studio(R, rough) * (0.55 + 0.45 * ao);
    col += glow;
    // keep whites white: straight up to 0.78, then a soft shoulder
    vec3 over = max(col - 0.78, 0.0);
    col = min(col, vec3(0.78)) + 0.22 * (1.0 - exp(-over / 0.30));
    col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
    float a = uFade;
    if (uMirror.x > 0.5) { float k = clamp(1.0 - (uMirror.y - vP.y) / 0.42, 0.0, 1.0); a *= 0.20 * k * k; }
    gl_FragColor = vec4(col * a, a);
  }`;

  /* ================= over-ear headphones, ray-marched ================= */
  const VERT = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }';
  const FRAG = `
  precision highp float;
  uniform vec2 res;
  uniform float view;
  uniform vec3 at0;
  uniform mat3 rot0;
  uniform vec3 tint;

  float capsule(vec3 p, vec3 a, vec3 b, float r) { vec3 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h) - r; }
  float smin(float a, float b, float k) { float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0); return mix(b, a, h) - k * h * (1.0 - h); }
  float cylinderX(vec3 p, float r, float h, float round) { vec2 d = vec2(length(p.yz) - r, abs(p.x) - h) + round; return min(max(d.x, d.y), 0.0) + length(max(d, 0.0)) - round; }

  vec2 cans(vec3 p) {
    vec3 q = vec3(abs(p.x), p.y, p.z);
    float cup = cylinderX(q - vec3(0.56, -0.24, 0.0), 0.31, 0.115, 0.09);
    float pad = cylinderX(q - vec3(0.42, -0.24, 0.0), 0.285, 0.07, 0.065);
    vec2 c = p.xy - vec2(0.0, -0.06);
    float band = length(vec2(length(c) - 0.62, p.z)) - 0.062;
    band = max(band, -0.02 - c.y);
    float arm = capsule(q, vec3(0.62, -0.08, 0.0), vec3(0.62, -0.24, 0.0), 0.045);
    vec2 r = vec2(smin(cup, arm, 0.04), 5.0);
    if (r.x < 0.005 && abs(length(q.yz - vec2(-0.24, 0.0)) - 0.17) < 0.012 && q.x > 0.6) r.y = 3.0;   // a ring of metal on each cup
    if (band < r.x) r = vec2(band, 5.0);
    if (pad < r.x) r = vec2(pad, 2.0);
    return r;
  }

  vec2 scene(vec3 p) { return cans(rot0 * (p - at0)); }
  vec3 normal(vec3 p) {
    vec2 e = vec2(1.0, -1.0) * 0.0012;
    return normalize(e.xyy * scene(p + e.xyy).x + e.yyx * scene(p + e.yyx).x + e.yxy * scene(p + e.yxy).x + e.xxx * scene(p + e.xxx).x);
  }
  float shadeAO(vec3 p, vec3 n) { float o = 0.0, w = 1.0; for (int i = 1; i <= 3; i++) { float h = 0.05 * float(i); o += (h - scene(p + n * h).x) * w; w *= 0.6; } return clamp(1.0 - 2.4 * o, 0.0, 1.0); }

  vec3 studio(vec3 d) {
    vec3 c = vec3(mix(0.04, 0.42, smoothstep(-0.5, 0.9, d.y)));
    c += vec3(1.35) * smoothstep(0.80, 0.97, dot(d, normalize(vec3(-0.55, 0.62, 0.55))));
    c += vec3(0.85) * smoothstep(0.11, 0.0, abs(d.x - 0.74)) * smoothstep(-0.7, 0.1, d.y);
    c += tint * 0.85 * smoothstep(0.2, 1.0, dot(d, normalize(vec3(0.7, -0.35, -0.55))));
    c += tint.zyx * 0.55 * smoothstep(0.35, 1.0, dot(d, normalize(vec3(-0.8, -0.1, -0.5))));
    return c;
  }

  vec3 light(vec3 p, vec3 rd, float mat) {
    vec3 n = normal(p), r = reflect(rd, n);
    vec3 key = normalize(vec3(-0.5, 0.7, 0.6));
    float diff = max(dot(n, key), 0.0), fill = max(dot(n, normalize(vec3(0.7, 0.1, 0.5))), 0.0);
    float fres = pow(1.0 - max(dot(n, -rd), 0.0), 4.0);
    float ao = shadeAO(p, n);
    float spec = pow(max(dot(r, key), 0.0), 70.0);
    vec3 col;
    if (mat < 2.5) col = vec3(0.13, 0.135, 0.15) * (0.35 + 0.9 * diff + 0.3 * fill) * ao + studio(r) * (0.015 + 0.22 * fres) + spec * 0.06;
    else if (mat < 3.5) col = studio(r) * vec3(0.82, 0.84, 0.9) * (0.75 + 0.25 * ao) + spec * 1.2;
    else col = vec3(0.16, 0.17, 0.20) * (0.35 + 0.75 * diff + 0.25 * fill) * ao + studio(r) * (0.14 + 0.55 * fres) + spec * 0.55;
    col += tint * fres * 0.45;
    return col;
  }

  void main() {
    vec2 uv = (gl_FragCoord.xy - 0.5 * res) / res.y * 2.0 * view;
    vec3 ro = vec3(0.0, 0.0, 5.0), rd = normalize(vec3(uv, 0.0) - ro);
    float px = 2.0 * view / res.y;
    if (length(cross(at0 - ro, rd)) > 1.05) { gl_FragColor = vec4(0.0); return; }
    float t = 3.4, near = 1e3, nearT = 3.4, nearM = 1.0;
    for (int i = 0; i < 72; i++) {
      vec2 h = scene(ro + rd * t);
      if (h.x < near) { near = h.x; nearT = t; nearM = h.y; }
      if (h.x < 0.0008 || t > 6.8) break;
      t += h.x * 0.85;
    }
    float cover = 1.0 - smoothstep(0.0, px * 1.4, near);
    if (cover <= 0.0) { gl_FragColor = vec4(0.0); return; }
    vec3 col = light(ro + rd * nearT, rd, nearM);
    col = col / (1.0 + col * 0.22) * 1.12;
    col = pow(clamp(col, 0.0, 1.0), vec3(0.92));
    gl_FragColor = vec4(col * cover, cover);
  }`;

  // rotation about y (turn), x (nod) and z (lean), as the matrix that takes a point INTO the object's own space
  function inverse(turn, nod, lean) {
    const cy = Math.cos(turn), sy = Math.sin(turn), cx = Math.cos(nod), sx = Math.sin(nod), cz = Math.cos(lean), sz = Math.sin(lean);
    const m = [cz * cy - sz * sx * sy, -sz * cx, cz * sy + sz * sx * cy, sz * cy + cz * sx * sy, cz * cx, sz * sy - cz * sx * cy, -cx * sy, sx, cx * cy];
    return new Float32Array(m);                 // the rows of R handed over as columns = its transpose = its inverse
  }

  /* ================= setting up ================= */
  function program(gl, vs, fs, names, attributes) {
    const part = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : (console.warn(gl.getShaderInfoLog(s)), null); };
    const v = part(gl.VERTEX_SHADER, vs), f = part(gl.FRAGMENT_SHADER, fs);
    if (!v || !f) return null;
    const p = gl.createProgram();
    gl.attachShader(p, v); gl.attachShader(p, f);
    attributes.forEach((a, i) => gl.bindAttribLocation(p, i, a));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.warn(gl.getProgramInfoLog(p)); return null; }
    const u = {};
    for (const n of names) u[n] = gl.getUniformLocation(p, n);
    return { p, u };
  }
  function upload(gl, mesh) {
    const data = new Float32Array((mesh.pos.length / 3) * 9);
    for (let i = 0; i < mesh.pos.length / 3; i++) data.set([mesh.pos[i * 3], mesh.pos[i * 3 + 1], mesh.pos[i * 3 + 2], mesh.nor[i * 3], mesh.nor[i * 3 + 1], mesh.nor[i * 3 + 2], mesh.uv[i * 2], mesh.uv[i * 2 + 1], mesh.ao[i]], i * 9);
    const v = gl.createBuffer(), e = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, v); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, e); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(mesh.index), gl.STATIC_DRAW);
    return { v, e, n: mesh.index.length };
  }
  let shapes = null;                          // the meshes are worked out once, then shared by every canvas
  const build = () => shapes || (shapes = {
    bud: surface(budField, [-0.40, -0.45, -0.34], [0.46, 0.62, 0.30], 0.0095), tip: eartip(),
    base: surface(baseField, [-0.90, -0.85, -0.36], [0.90, 0.05, 0.36], 0.019),
    lid: surface(lidField, [-0.90, -0.05, -0.36], [0.90, 0.55, 0.36], 0.019),
    hinge: surface(hingeField, [-0.32, -0.04, -0.32], [0.32, 0.05, -0.22], 0.0085),
  });

  const made = new WeakMap();
  function setup(canvas) {
    if (made.has(canvas)) return made.get(canvas);
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: true, powerPreference: 'low-power' });
    const kit = gl ? { gl } : null;
    made.set(canvas, kit);
    return kit;
  }
  function budsKit(kit) {
    if (kit.buds !== undefined) return kit.buds;
    const { gl } = kit, prog = program(gl, MVERT, MFRAG, ['uModel', 'uCam', 'uMat', 'uFade', 'uSweep', 'uOpen', 'uMirror'], ['aPos', 'aNor', 'aUv', 'aAo']);
    if (!prog) return (kit.buds = null);
    const mesh = {};
    for (const [name, m] of Object.entries(build())) mesh[name] = upload(gl, m);
    return (kit.buds = { ...prog, mesh });
  }
  function cansKit(kit) {
    if (kit.cans !== undefined) return kit.cans;
    const { gl } = kit, prog = program(gl, VERT, FRAG, ['res', 'view', 'at0', 'rot0', 'tint'], ['p']);
    if (!prog) return (kit.cans = null);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    return (kit.cans = { ...prog, quad });
  }

  function size(canvas, gl, most) {
    const dpr = Math.min(2.6, (window.devicePixelRatio || 1) * 1.6);
    const w = Math.round(Math.min(most, canvas.clientWidth * dpr)), h = Math.round(w * (canvas.clientHeight / Math.max(1, canvas.clientWidth)));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    return [w, h];
  }

  /* ================= the choreography ================= */
  // 0 s the case rises in · 0.8 s the lid opens · 1.5 s the buds lift straight out, then turn to face you · 2.3 s the
  // case drops away · 3.3 s each bud takes one slow full turn.
  const HERO_Y = -0.15, BIG = 1.66;
  function scene(t) {
    const enter = spring(t * 1.05), open = spring((t - 0.8) * 1.05), leave = glide((t - 2.3) / 0.85), wide = Math.min(1, Math.max(0, open));
    const stay = {
      pos: [0, mix(0.14, -0.02, wide) - (1 - enter) * 1.5, 0],
      q: qm(qx(0.08 + 0.24 * wide), qy(-0.12 - (1 - ease(t / 0.9)) * 0.9 + 0.10 * glide((t - 0.9) / 1.6))),
      s: mix(1.27, 1.12, wide),
    };
    const box = { pos: add(stay.pos, [0, -1.0 * leave, -0.9 * leave]), q: stay.q, s: stay.s * (1 - 0.14 * leave), fade: Math.min(1, t * 4) * (1 - leave) };
    box.floor = box.pos[1] - 0.81 * box.s;
    const buds = [-1, 1].map((side, i) => {
      const start = 1.50 + i * 0.14, k = (t - start) / 1.45, up = glide(k * 1.5), over = glide((k - 0.30) / 0.70), idle = Math.max(0, t - start - 1.45), live = Math.min(1, idle / 0.9);
      // standing in the case, stem down inside it, ear tips facing each other
      const rest = { pos: add(stay.pos, qv(stay.q, mul([side * 0.40, -0.085, 0.02], stay.s))), q: qm(stay.q, qy(side * (Math.PI - 0.55))), s: stay.s };
      const hero = {
        pos: [side * 0.73, HERO_Y + Math.sin(idle * 1.5 + i * 2.1) * 0.030 * live, 0.10],
        q: qm(qy(-side * 0.16 + Math.sin(idle * 0.85 + i) * 0.15 * live), qm(qx(0.05), qz(side * 0.07))), s: BIG + 0.08 * glide((t - 3.0) / 3.0),
      };
      const lifted = [rest.pos[0], rest.pos[1] + 0.52, rest.pos[2]];
      const pos = lerp3(lerp3(rest.pos, lifted, up), hero.pos, over);          // straight up first, so the stems come clear
      const turn = qy(side * glide((t - 3.35 - i * 0.16) / 2.3) * Math.PI * 2);
      return {
        pos, q: qm(slerp(rest.q, hero.q, over), turn), s: mix(rest.s, hero.s, over), side, fade: Math.min(1, t * 4),
        floor: mix(box.floor, HERO_Y - 0.39 * BIG - 0.05, over),
      };
    });
    const sweep = 1.9 * (1 - ease(t / 2.2)) + Math.sin(t * 0.7) * 0.20 - 0.7 * Math.sin(Math.PI * glide((t - 1.6) / 1.8));
    return { box, buds, lidAngle: -1.85 * Math.max(0, open), sweep, lit: Math.min(1, Math.max(0, (t - 0.9) * 3)) };
  }

  function drawBuds(canvas, kit, t) {
    const b = budsKit(kit);
    if (!b) return false;
    const { gl } = kit, { u, mesh } = b;
    const [w, h] = size(canvas, gl, 1500);
    gl.useProgram(b.p);
    gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    for (let i = 0; i < 4; i++) gl.enableVertexAttribArray(i);
    const aspect = w / Math.max(1, h);
    gl.uniform3f(u.uCam, aspect, Math.max(1.05, 1.70 / aspect), 6.2);
    const { box, buds, lidAngle, sweep, lit } = scene(t);
    gl.uniform1f(u.uSweep, sweep); gl.uniform1f(u.uOpen, lit);
    let floor = null;                                                  // set while the reflection is being drawn
    const put = (m, matrix, mat, fade) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, m.v); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.e);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 12);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 36, 24); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 36, 32);
      let at = matrix;
      if (floor !== null) { at = matrix.slice(); at[1] = -at[1]; at[5] = -at[5]; at[9] = -at[9]; at[13] = 2 * floor - at[13]; }
      gl.uniformMatrix4fv(u.uModel, false, at); gl.uniform1f(u.uMat, mat); gl.uniform1f(u.uFade, fade);
      gl.uniform2f(u.uMirror, floor === null ? 0 : 1, floor === null ? 0 : floor);
      gl.drawElements(gl.TRIANGLES, m.n, gl.UNSIGNED_SHORT, 0);
    };
    const objects = (mirrored) => {
      if (box.fade > 0.01) {
        floor = mirrored ? box.floor : null;
        const k = box.s, base = model(box.pos, box.q, [k, k, k]);
        put(mesh.base, base, 2, box.fade); put(mesh.hinge, base, 4, box.fade);
        // the lid turns about its hinge along the back edge
        const hinge = [0, 0, -DEEP + 0.03], turn = qx(lidAngle), shift = sub(hinge, qv(turn, hinge));
        put(mesh.lid, model(add(box.pos, qv(box.q, mul(shift, k))), qm(box.q, turn), [k, k, k]), 3, box.fade);
      }
      for (const bud of buds) {
        floor = mirrored ? bud.floor : null;
        const m = model(bud.pos, bud.q, [bud.side * bud.s, bud.s, bud.s]);
        put(mesh.bud, m, 0, bud.fade); put(mesh.tip, m, 1, bud.fade);
      }
    };
    objects(true);                                                     // first the reflection in the dark glass below
    gl.clear(gl.DEPTH_BUFFER_BIT);
    objects(false);
    return true;
  }

  function drawCans(canvas, kit, t) {
    const c = cansKit(kit);
    if (!c) return false;
    const { gl } = kit, { u } = c;
    const [w, h] = size(canvas, gl, 760);
    gl.useProgram(c.p);
    gl.disable(gl.DEPTH_TEST);
    for (let i = 1; i < 4; i++) gl.disableVertexAttribArray(i);
    gl.bindBuffer(gl.ARRAY_BUFFER, c.quad);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const s = spring(t - 0.02), e = ease((t - 0.02) / 1.25), idle = Math.max(0, t - 0.62), live = Math.min(1, idle);
    gl.uniform2f(u.res, w, h);
    gl.uniform1f(u.view, Math.max(0.92, (0.98 * h) / Math.max(1, w)));
    gl.uniform3f(u.at0, 0, 0.06 + (1 - s) * -1.1 + Math.sin(idle * 1.9) * 0.028 * live, 0);
    gl.uniformMatrix3fv(u.rot0, false, inverse((1 - e) * 6.283 + Math.sin(idle * 1.35) * 0.68 * live, 0.16, Math.sin(idle * 0.8) * 0.04));
    gl.uniform3f(u.tint, 0.36, 0.52, 1.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }

  // one still of the animation, t seconds in
  function draw(canvas, kind, t) {
    const kit = setup(canvas);
    if (!kit) return false;
    return kind === 'over' ? drawCans(canvas, kit, t) : drawBuds(canvas, kit, t);
  }

  // the film, fetched once and held: playing from memory needs nothing special from the server or the phone app
  let film = null;
  fetch('/media/airpods.webm').then((r) => (r.ok ? r.blob() : null))
    .then((b) => { if (b && b.size > 10000) film = URL.createObjectURL(new Blob([b], { type: 'video/webm' })); })
    .catch(() => {});

  function playFilm(canvas) {
    const v = document.createElement('video');
    v.className = (canvas.className + ' bd-film').trim();
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = film;
    canvas.style.display = 'none';
    canvas.after(v);
    let live = null;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (still) v.addEventListener('loadedmetadata', () => { v.currentTime = v.duration - 0.05; }, { once: true });
    else v.play().catch(() => { v.remove(); canvas.style.display = ''; live = playLive(canvas, 'buds'); });   // can't play it: draw instead
    return { stop: () => { v.pause(); v.remove(); canvas.style.display = ''; live?.stop(); } };
  }
  const play = (canvas, kind) => (kind === 'buds' && film ? playFilm(canvas) : playLive(canvas, kind));

  function playLive(canvas, kind) {
    if (!draw(canvas, kind, 0)) return null;      // the first frame also builds the shapes, so the clock starts after it
    let raf = 0, last = 0;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches, t0 = performance.now();
    raf = requestAnimationFrame(function frame(now) {
      raf = requestAnimationFrame(frame);
      if (now - last < 14) return;                                    // 60 a second is plenty
      last = now;
      draw(canvas, kind, still ? 6 : Math.max(0, (now - t0) / 1000));
    });
    return { stop: () => cancelAnimationFrame(raf) };
  }

  const kind = (name) => (/buds|airdopes|airdew|airbass|pods|tws|earbud|ear ?\(/i.test(name || '') ? 'buds'
    : /headphone|headset|over.?ear|wh-?\d|tune ?[57]\d\d|studio|momentum|quietcomfort|\bqc\b|rockerz [45]\d\d/i.test(name || '') ? 'over' : 'buds');

  // work the shapes out before they are needed, so the first hello doesn't stutter
  setTimeout(() => (window.requestIdleCallback || setTimeout)(() => { try { if (!film) build(); } catch {} }), 2500);

  window.BudsFx = { play, draw, kind };
})();
