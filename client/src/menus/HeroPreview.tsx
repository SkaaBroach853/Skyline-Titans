// Turntable 3D preview of a hero (its own small renderer), used by the Hero Vault.
import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { HeroId, Slot } from "@st/shared";
import { HEROES } from "@st/shared";
import { HeroModel } from "../heroes/HeroModel";

export function HeroPreview({ hero, height = 420 }: { hero: HeroId; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.setSize(el.clientWidth, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const cfg = HEROES[hero];
    const cam = new THREE.PerspectiveCamera(32, el.clientWidth / height, 0.1, 100);
    const h = cfg.height;
    cam.position.set(0, h * 0.62, h * 2.35 + 1.2);
    cam.lookAt(0, h * 0.5, 0);
    scene.add(new THREE.HemisphereLight(0xc8dcff, 0x2a2030, 1.2));
    const key = new THREE.DirectionalLight(0xffe2c0, 2.6);
    key.position.set(3, 5, 4);
    scene.add(key);
    const rim = new THREE.DirectionalLight(new THREE.Color(cfg.glow), 3);
    rim.position.set(-4, 3, -3);
    scene.add(rim);
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(h * 0.9, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(cfg.glow), transparent: true, opacity: 0.18 }),
    );
    scene.add(floor);
    const model = new HeroModel(hero, { quality: "high" });
    model.root.rotation.y = Math.PI * 0.85;
    scene.add(model.root);
    let raf = 0;
    let last = performance.now();
    let castT = 1.2;
    const slots: Slot[] = ["primary", "secondary", "skill", "ultimate"];
    let si = 0;
    let dragging = false;
    let lastX = 0;
    let spin = 0.35;
    const down = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      model.root.rotation.y += (e.clientX - lastX) * 0.012;
      lastX = e.clientX;
      spin = 0;
    };
    const up = () => {
      dragging = false;
      spin = 0.35;
    };
    renderer.domElement.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      model.root.rotation.y += dt * spin;
      castT -= dt;
      if (castT <= 0) {
        castT = 2.2;
        model.triggerCast(slots[si++ % slots.length]);
      }
      model.update(dt, { speed: 0, vy: 0, mode: "ground", onGround: true, pitch: 0, flags: 0, alive: true });
      renderer.render(scene, cam);
    };
    raf = requestAnimationFrame(loop);
    const onResize = () => {
      renderer.setSize(el.clientWidth, height);
      cam.aspect = el.clientWidth / height;
      cam.updateProjectionMatrix();
    };
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      model.dispose();
      floor.geometry.dispose();
      (floor.material as THREE.Material).dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [hero, height]);
  return <div className="hero-preview" ref={ref} style={{ height }} />;
}
