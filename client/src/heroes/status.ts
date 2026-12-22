// Shared, lazily created resources for status visuals (used by heroes and
// machines): a procedural hex-grid texture for shield bubbles and a ring of
// little stars for stuns.

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

let _hex: THREE.CanvasTexture | null = null;

/** Seamless hex-cell line texture (white on black, meant for additive use). */
export function hexTexture(): THREE.Texture {
  if (_hex) return _hex;
  const W = 256;
  const H = 222; // 2 rows of hexes tile vertically at this ratio
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    const r = W / 6;
    const h = Math.sqrt(3) * r;
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#ffffff";
    ctx.shadowColor = "#ffffff";
    ctx.shadowBlur = 6;
    for (let col = -1; col <= 4; col++) {
      for (let row = -1; row <= 3; row++) {
        const cx = col * r * 1.5;
        const cy = row * h + (col % 2 ? h / 2 : 0);
        ctx.beginPath();
        for (let i = 0; i <= 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const x = cx + Math.cos(a) * r * 0.94;
          const y = cy + Math.sin(a) * r * 0.94;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
    // soft inner fill so the bubble reads as a surface
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = "rgba(24,24,24,1)";
    ctx.fillRect(0, 0, W, H);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 3);
  tex.colorSpace = THREE.SRGBColorSpace;
  _hex = tex;
  return tex;
}

/**
 * Additive fresnel bubble: nearly clear in the middle, bright at the rim, with
 * a faint scrolling hex grid. One per instance (opacity / time uniforms).
 */
export function shieldMaterial(color: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      map: { value: hexTexture() },
      color: { value: color },
      opacity: { value: 1 },
      time: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vUv = uv * vec2(6.0, 3.0);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      uniform vec3 color;
      uniform float opacity;
      uniform float time;
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        float fr = 1.0 - abs(dot(normalize(vN), normalize(vV)));
        fr = pow(fr, 2.4);
        float hex = texture2D(map, vUv + vec2(time * 0.03, time * 0.05)).r;
        float a = opacity * (0.03 + 0.55 * fr + hex * (0.1 + 0.35 * fr));
        gl_FragColor = vec4(color, clamp(a, 0.0, 1.0));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

let _stars: THREE.BufferGeometry | null = null;

/** Four small four-point stars on a ring of radius ~0.17 (local units). */
export function statusStars(): THREE.BufferGeometry {
  if (_stars) return _stars;
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const st = new THREE.OctahedronGeometry(0.035, 0);
    st.scale(1, 1.6, 0.5);
    const st2 = new THREE.OctahedronGeometry(0.03, 0);
    st2.scale(1.6, 1, 0.5);
    for (const g of [st, st2]) {
      g.rotateY(-a);
      g.translate(Math.cos(a) * 0.17, Math.sin(a * 2) * 0.02, Math.sin(a) * 0.17);
      parts.push(g);
    }
  }
  _stars = mergeGeometries(parts, false) ?? parts[0];
  return _stars;
}
