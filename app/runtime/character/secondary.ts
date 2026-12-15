import * as THREE from "three";
import type { ChainDef } from "./procedural";

// Secondary motion for hair, skirt and ribbon chains: bounded Verlet particles pulled toward
// the rigid (rest-relative) pose, with gravity, wind, damping, segment-length constraints and
// sphere colliders.
//
// Determinism. Simulation normally depends on previous frames, which breaks seeking. The
// character therefore runs it in one of two explicit modes:
//  - windowed (default when the character follows a Performance): every update re-simulates a
//    fixed window (WINDOW_STEPS × STEP seconds) ending at the requested time, starting from
//    rest. The performance is a pure function of time, so the result depends only on time:
//    scrubbing, pausing, replaying and changing speed give identical frames. Cost is bounded.
//  - stateful (imperative control without a performance): state carries between updates and is
//    reset automatically on any backward or large jump (> 0.25 s), or explicitly with reset().

export const STEP = 1 / 30;
export const WINDOW_STEPS = 12;

export type SecondarySettings = { hairStiffness: number; clothStiffness: number; damping: number; gravity: number; wind: [number, number, number] };

type ChainState = {
  def: ChainDef;
  parent: THREE.Bone;
  bones: THREE.Bone[];
  /** Rest offsets of each tail (bone i+1 origin, then the end) in the parent bone's bind frame. */
  restLocal: THREE.Vector3[];
  /** Rest offset of the first bone's origin in the parent frame. */
  originLocal: THREE.Vector3;
  lengths: number[];
  /** Rest direction of each bone toward its tail, in the bone's own frame. */
  restDirs: THREE.Vector3[];
  colliders: { bone: THREE.Bone; offset: THREE.Vector3; radius: number }[];
  current: THREE.Vector3[];
  previous: THREE.Vector3[];
};

const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3(), target = new THREE.Vector3(), origin = new THREE.Vector3();
const scale = new THREE.Vector3();
const qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), qp = new THREE.Quaternion();

export class SecondaryMotion {
  private chains: ChainState[] = [];
  private lastTime: number | null = null;

  constructor(defs: ChainDef[], bones: Map<string, THREE.Bone>, bindPositions: Map<string, THREE.Vector3>) {
    for (const def of defs) {
      const parent = bones.get(def.parent)!;
      const parentPos = bindPositions.get(def.parent)!;
      const names = [...def.bones, def.end];
      const chainBones = def.bones.map((name) => bones.get(name)!);
      const restLocal = names.slice(1).map((name) => bindPositions.get(name)!.clone().sub(parentPos));
      const originLocal = bindPositions.get(def.bones[0])!.clone().sub(parentPos);
      const lengths = names.slice(1).map((name, i) => bindPositions.get(name)!.distanceTo(bindPositions.get(names[i])!));
      const restDirs = names.slice(1).map((name, i) => bindPositions.get(name)!.clone().sub(bindPositions.get(names[i])!).normalize());
      this.chains.push({
        def, parent, bones: chainBones, restLocal, originLocal, lengths, restDirs,
        colliders: def.colliders.map((collider) => ({ bone: bones.get(collider.bone)!, offset: new THREE.Vector3(...collider.offset), radius: collider.radius })),
        current: restLocal.map(() => new THREE.Vector3()), previous: restLocal.map(() => new THREE.Vector3()),
      });
    }
  }

  get count() { return this.chains.length; }

  reset() { this.lastTime = null; }

  private rigid(chain: ChainState, index: number, out: THREE.Vector3) {
    return out.copy(chain.restLocal[index]).applyMatrix4(chain.parent.matrixWorld);
  }

  private settle() {
    for (const chain of this.chains) {
      for (let i = 0; i < chain.current.length; i++) {
        // Rest pose: the chain's bones are not posed by clips, so reset them first.
        this.rigid(chain, i, chain.current[i]);
        chain.previous[i].copy(chain.current[i]);
      }
    }
  }

  private step(settings: SecondarySettings, time: number, dt: number) {
    const gust = 0.6 + 0.4 * Math.sin(time * 1.3) * Math.sin(time * 0.71 + 1);
    for (const chain of this.chains) {
      const cloth = chain.def.kind === "cloth";
      const stiffness = cloth ? settings.clothStiffness : settings.hairStiffness;
      const pull = 0.06 + 0.5 * stiffness;
      const keep = 1 - (0.06 + 0.4 * settings.damping);
      chain.parent.getWorldScale(scale);
      const worldScale = scale.x;
      origin.copy(chain.originLocal).applyMatrix4(chain.parent.matrixWorld);
      let anchor = origin;
      for (let i = 0; i < chain.current.length; i++) {
        const p = chain.current[i], q = chain.previous[i];
        tmp.subVectors(p, q).multiplyScalar(keep);
        q.copy(p);
        p.add(tmp);
        p.y -= 9.8 * settings.gravity * 0.35 * dt * dt * worldScale;
        p.x += settings.wind[0] * gust * dt * dt * worldScale;
        p.y += settings.wind[1] * gust * dt * dt * worldScale;
        p.z += settings.wind[2] * gust * dt * dt * worldScale;
        p.lerp(this.rigid(chain, i, target), pull);
        // Segment length.
        tmp.subVectors(p, anchor);
        const length = chain.lengths[i] * worldScale;
        p.copy(anchor).addScaledVector(tmp.normalize(), length);
        // Colliders.
        for (const collider of chain.colliders) {
          tmp2.copy(collider.offset).applyMatrix4(collider.bone.matrixWorld);
          const radius = collider.radius * worldScale;
          tmp.subVectors(p, tmp2);
          const distance = tmp.length();
          if (distance < radius && distance > 1e-6) p.copy(tmp2).addScaledVector(tmp, radius / distance);
        }
        anchor = p;
      }
    }
  }

  /** Orients each chain bone toward its simulated tail. */
  private apply() {
    for (const chain of this.chains) {
      for (let i = 0; i < chain.bones.length; i++) {
        const bone = chain.bones[i];
        bone.quaternion.identity();
        bone.updateMatrixWorld(true);
        bone.getWorldPosition(origin);
        bone.getWorldQuaternion(qb);
        tmp.copy(chain.restDirs[i]).applyQuaternion(qb);
        tmp2.subVectors(chain.current[i], origin);
        if (tmp2.lengthSq() < 1e-12) continue;
        tmp2.normalize();
        qa.setFromUnitVectors(tmp, tmp2).multiply(qb);
        bone.parent!.getWorldQuaternion(qp);
        bone.quaternion.copy(qp.invert().multiply(qa));
        bone.updateMatrixWorld(true);
      }
    }
  }

  /**
   * Windowed update. `pose(time)` must put the skeleton in its (non-secondary) pose for `time`
   * and update world matrices; it is called WINDOW_STEPS + 1 times, ending at `time`.
   */
  updateWindowed(time: number, settings: SecondarySettings, pose: (time: number) => void) {
    const start = time - WINDOW_STEPS * STEP;
    pose(start);
    this.settle();
    for (let k = 1; k <= WINDOW_STEPS; k++) {
      const t = start + k * STEP;
      pose(t);
      this.step(settings, t, STEP);
    }
    this.apply();
    this.lastTime = time;
  }

  /** Stateful update; resets on backward or large jumps so scrubbing never shows stale motion. */
  updateStateful(time: number, settings: SecondarySettings) {
    if (this.lastTime === null || time < this.lastTime || time - this.lastTime > 0.25) {
      this.settle();
    } else {
      let remaining = time - this.lastTime;
      while (remaining > 1e-6) {
        const dt = Math.min(STEP, remaining);
        this.step(settings, time - remaining + dt, dt);
        remaining -= dt;
      }
    }
    this.apply();
    this.lastTime = time;
  }

  /** Puts every chain bone back in its bind orientation (before posing). */
  rest() {
    for (const chain of this.chains) for (const bone of chain.bones) bone.quaternion.identity();
  }
}
