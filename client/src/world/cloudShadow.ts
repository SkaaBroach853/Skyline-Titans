// Moving cloud shadows for SKYLINE TITANS.
//
// CloudField (clouds.ts) rasterises the cloud cover, projected along the sun
// onto a horizontal plane at cloud height, into a small coverage texture
// around the camera. Any built-in material can sample it: the receiver point
// is projected along the sun onto the same plane, so shadows land correctly
// on streets and rooftops alike, and only the direct sunlight is dimmed
// (sky light still fills the shadow). Kept separate from clouds.ts so
// shaders.ts can use it without an import cycle.
import * as THREE from "three";

/** 1x1 "no cloud" texture used while no cloud field owns the uniforms. */
export const CLOUD_SHADOW_BLANK = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
CLOUD_SHADOW_BLANK.needsUpdate = true;

/** Shared uniforms (one Environment at a time owns them). */
export const CLOUD_SHADOW = {
  uCloudSh: { value: CLOUD_SHADOW_BLANK as THREE.Texture },
  /** x0, z0 of the window, 1 / window size, strength (0 = off). */
  uCloudWin: { value: new THREE.Vector4(0, 0, 0, 0) },
  /** sun.x / sun.y, sun.z / sun.y, plane height. */
  uCloudPlane: { value: new THREE.Vector3(0, 0, 600) },
};

const GLSL_DECL = /* glsl */ `
uniform sampler2D uCloudSh;
uniform vec4 uCloudWin;
uniform vec3 uCloudPlane;
float stCloudShade(vec3 wp) {
  if (uCloudWin.w <= 0.0) return 1.0;
  vec2 p = wp.xz + uCloudPlane.xy * (uCloudPlane.z - wp.y);
  vec2 uv = (p - uCloudWin.xy) * uCloudWin.z;
  vec2 e = min(uv, 1.0 - uv);
  float fade = smoothstep(0.0, 0.08, min(e.x, e.y));
  return 1.0 - uCloudWin.w * fade * texture2D(uCloudSh, clamp(uv, 0.0, 1.0)).r;
}
`;

/**
 * Patch a built-in material's shader (inside onBeforeCompile) so the direct
 * sunlight is shaded by the clouds. posVar = a varying with the world position.
 */
export function bindCloudShadow(shader: THREE.WebGLProgramParametersWithUniforms, posVar: string): void {
  if (!shader.fragmentShader.includes("#include <aomap_fragment>")) return;
  shader.uniforms.uCloudSh = CLOUD_SHADOW.uCloudSh;
  shader.uniforms.uCloudWin = CLOUD_SHADOW.uCloudWin;
  shader.uniforms.uCloudPlane = CLOUD_SHADOW.uCloudPlane;
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", `#include <common>\n${GLSL_DECL}`)
    .replace(
      "#include <aomap_fragment>",
      `{
        float stCS = stCloudShade(${posVar});
        reflectedLight.directDiffuse *= stCS;
        reflectedLight.directSpecular *= stCS;
      }
      #include <aomap_fragment>`,
    );
}
