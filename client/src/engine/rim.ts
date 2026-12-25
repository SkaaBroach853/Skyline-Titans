// Fresnel rim light for characters and vehicles: a view-dependent edge
// brightening (Schlick-like falloff) tinted by the sky on the shade side and
// by the sun on the lit side, so silhouettes read against busy backgrounds.
// Patched into MeshStandardMaterial via onBeforeCompile, chaining any patch the
// material already has.
import * as THREE from "three";

/** Shared uniforms: Environment writes the sun direction once it is built. */
export const RIM = {
  uRimSun: { value: new THREE.Vector3(-0.72, 0.53, 0.45).normalize() },
  uRimSky: { value: new THREE.Color().setRGB(0.32, 0.46, 0.78, THREE.LinearSRGBColorSpace) },
  uRimSunCol: { value: new THREE.Color().setRGB(1.0, 0.8, 0.6, THREE.LinearSRGBColorSpace) },
};

const RIM_GLSL = /* glsl */ `
{
  // view-space normal and direction to the camera
  vec3 rN = normalize(normal);
  vec3 rV = normalize(vViewPosition);
  float rNV = clamp(dot(rN, rV), 0.0, 1.0);
  float rF = pow(1.0 - rNV, 4.0);
  vec3 rS = normalize((viewMatrix * vec4(uRimSun, 0.0)).xyz);
  float rLit = smoothstep(-0.25, 0.65, dot(rN, rS));
  // back-lit edges (sun behind the object) glow warmest
  float rBack = pow(clamp(dot(-rV, rS), 0.0, 1.0), 2.0);
  vec3 rC = mix(uRimSky, uRimSunCol * (1.0 + 1.5 * rBack), rLit);
  outgoingLight += rC * rF * uRimStrength * (0.6 + 0.4 * max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)));
}
`;

/** Add the rim term to a lit material. strength ~0.2..0.6 (linear HDR). */
export function addRim<T extends THREE.MeshStandardMaterial>(m: T, strength = 0.38): T {
  const prev = m.onBeforeCompile;
  // The default cache key is onBeforeCompile.toString(), which this wrapper
  // replaces: key on the original patch's source so differently patched
  // materials never share a program.
  const prevKey =
    m.customProgramCacheKey === THREE.Material.prototype.customProgramCacheKey ? () => prev.toString() : m.customProgramCacheKey.bind(m);
  const uStrength = { value: strength };
  m.onBeforeCompile = function (this: T, sh, renderer) {
    prev.call(this, sh, renderer);
    sh.uniforms.uRimSun = RIM.uRimSun;
    sh.uniforms.uRimSky = RIM.uRimSky;
    sh.uniforms.uRimSunCol = RIM.uRimSunCol;
    sh.uniforms.uRimStrength = uStrength;
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 uRimSun;\nuniform vec3 uRimSky;\nuniform vec3 uRimSunCol;\nuniform float uRimStrength;")
      .replace("#include <opaque_fragment>", RIM_GLSL + "#include <opaque_fragment>");
  };
  m.customProgramCacheKey = () => prevKey() + "|rim";
  return m;
}
