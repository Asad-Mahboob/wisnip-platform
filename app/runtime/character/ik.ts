import * as THREE from "three";

// Analytic two-bone inverse kinematics (shoulder–elbow–wrist, hip–knee–ankle). The chain keeps
// its bend plane close to `pole` so elbows and knees bend the anatomical way. Rotations are
// applied in world space and converted to each bone's local frame, so the solver works for the
// procedural rig and for imported skeletons with arbitrary bone axes.

const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), t = new THREE.Vector3();
const ab = new THREE.Vector3(), ac = new THREE.Vector3(), at = new THREE.Vector3(), ba = new THREE.Vector3(), bc = new THREE.Vector3();
const axis = new THREE.Vector3(), q = new THREE.Quaternion(), world = new THREE.Quaternion(), parentWorld = new THREE.Quaternion();
const pole = new THREE.Vector3();

function rotateWorld(bone: THREE.Object3D, rotation: THREE.Quaternion) {
  bone.getWorldQuaternion(world);
  if (bone.parent) bone.parent.getWorldQuaternion(parentWorld); else parentWorld.identity();
  // local' = parent⁻¹ · rotation · world
  bone.quaternion.copy(parentWorld.invert().multiply(rotation).multiply(world));
  bone.updateMatrixWorld(true);
}

const clampCos = (value: number) => Math.min(1, Math.max(-1, value));

/**
 * Moves `end` toward `target` (world space) by rotating `upper` and `lower`, blending with the
 * current pose by `weight`. Unreachable targets straighten the limb toward them.
 */
export function solveTwoBone(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3,
  poleHint: THREE.Vector3 | null, weight = 1) {
  if (weight <= 0) return;
  upper.updateWorldMatrix(true, true);
  upper.getWorldPosition(a); lower.getWorldPosition(b); end.getWorldPosition(c); t.copy(target);
  const lab = b.distanceTo(a), lcb = b.distanceTo(c);
  if (lab < 1e-6 || lcb < 1e-6) return;
  const lat = Math.min(lab + lcb - 1e-4, Math.max(1e-4, t.distanceTo(a)));

  // 1. Bend the middle joint so the chain spans the target distance.
  ac.subVectors(c, a).normalize(); ab.subVectors(b, a).normalize(); ba.subVectors(a, b).normalize(); bc.subVectors(c, b).normalize();
  const acAb0 = Math.acos(clampCos(ac.dot(ab)));
  const baBc0 = Math.acos(clampCos(ba.dot(bc)));
  const acAb1 = Math.acos(clampCos((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat)));
  const baBc1 = Math.acos(clampCos((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb)));
  if (poleHint) {
    pole.copy(poleHint).sub(a);
    axis.crossVectors(ac, pole);
  } else axis.crossVectors(ac, ab);
  if (axis.lengthSq() < 1e-10) axis.set(1, 0, 0);
  axis.normalize();
  rotateWorld(upper, q.setFromAxisAngle(axis, (acAb1 - acAb0) * weight));
  rotateWorld(lower, q.setFromAxisAngle(axis, (baBc1 - baBc0) * weight));

  // 2. Swing the whole chain onto the target direction.
  upper.getWorldPosition(a); end.getWorldPosition(c);
  ac.subVectors(c, a).normalize(); at.subVectors(t, a).normalize();
  const swing = Math.acos(clampCos(ac.dot(at)));
  axis.crossVectors(ac, at);
  if (axis.lengthSq() > 1e-10 && swing > 1e-5) rotateWorld(upper, q.setFromAxisAngle(axis.normalize(), swing * weight));
}
