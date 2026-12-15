// Semantic humanoid joints shared by every character backend.
//
// Names follow the VRM humanoid bone vocabulary (hips, spine, chest, neck, head,
// leftUpperArm, ...), so imported rigs that already use those names map without
// configuration, while the contract itself does not depend on VRM or any file format.
//
// Pose convention (graphics independent): every joint's rotation is an XYZ Euler
// offset in degrees from its bind pose, in a bind frame whose axes are the character's
// axes (Y up, the character faces +Z, the character's left is +X). With that frame:
//   spine/neck/head +X bends forward, +Y turns toward the character's left,
//   thighs and upper arms -X swing forward, knees +X flex, elbows -X flex,
//   left arm +Z raises outward, right arm -Z raises outward.

export const JOINTS = [
  "hips", "spine", "chest", "neck", "head",
  "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
  "leftUpperLeg", "leftLowerLeg", "leftFoot",
  "rightUpperLeg", "rightLowerLeg", "rightFoot",
] as const;

export type Joint = (typeof JOINTS)[number];

export const JOINT_PARENT: Record<Joint, Joint | null> = {
  hips: null, spine: "hips", chest: "spine", neck: "chest", head: "neck",
  leftShoulder: "chest", leftUpperArm: "leftShoulder", leftLowerArm: "leftUpperArm", leftHand: "leftLowerArm",
  rightShoulder: "chest", rightUpperArm: "rightShoulder", rightLowerArm: "rightUpperArm", rightHand: "rightLowerArm",
  leftUpperLeg: "hips", leftLowerLeg: "leftUpperLeg", leftFoot: "leftLowerLeg",
  rightUpperLeg: "hips", rightLowerLeg: "rightUpperLeg", rightFoot: "rightLowerLeg",
};

export type Euler = [number, number, number];
/** Joint rotations in degrees (bind-relative) plus an optional root offset in metres. */
export type Pose = { joints: Partial<Record<Joint, Euler>>; root?: Euler; rootYaw?: number };

/** Anatomical limits in degrees, [min, max] per axis. Applied after every pose composition. */
export const JOINT_LIMITS: Record<Joint, [Euler, Euler]> = {
  hips: [[-60, -180, -45], [60, 180, 45]],
  spine: [[-30, -30, -25], [45, 30, 25]],
  chest: [[-25, -30, -20], [40, 30, 20]],
  neck: [[-35, -50, -30], [45, 50, 30]],
  head: [[-40, -70, -35], [40, 70, 35]],
  leftShoulder: [[-20, -15, -10], [20, 15, 35]],
  rightShoulder: [[-20, -15, -35], [20, 15, 10]],
  leftUpperArm: [[-170, -90, -40], [70, 90, 175]],
  rightUpperArm: [[-170, -90, -175], [70, 90, 40]],
  leftLowerArm: [[-150, -90, -10], [0, 90, 10]],
  rightLowerArm: [[-150, -90, -10], [0, 90, 10]],
  leftHand: [[-70, -40, -80], [70, 40, 80]],
  rightHand: [[-70, -40, -80], [70, 40, 80]],
  leftUpperLeg: [[-120, -45, -20], [45, 45, 60]],
  rightUpperLeg: [[-120, -45, -60], [45, 45, 20]],
  leftLowerLeg: [[0, -10, -5], [150, 10, 5]],
  rightLowerLeg: [[0, -10, -5], [150, 10, 5]],
  leftFoot: [[-45, -25, -20], [50, 25, 20]],
  rightFoot: [[-45, -25, -20], [50, 25, 20]],
};

export const UPPER_BODY: ReadonlySet<Joint> = new Set<Joint>([
  "spine", "chest", "neck", "head", "leftShoulder", "leftUpperArm", "leftLowerArm", "leftHand",
  "rightShoulder", "rightUpperArm", "rightLowerArm", "rightHand",
]);
export const LOWER_BODY: ReadonlySet<Joint> = new Set<Joint>(JOINTS.filter((joint) => !UPPER_BODY.has(joint)));
export const HEAD_ONLY: ReadonlySet<Joint> = new Set<Joint>(["neck", "head"]);

export type JointMask = "full" | "upper" | "lower" | "head" | "arms" | "legs";
const ARMS = new Set<Joint>(JOINTS.filter((joint) => /Shoulder|Arm|Hand/.test(joint)));
const LEGS = new Set<Joint>(JOINTS.filter((joint) => /Leg|Foot/.test(joint)));
export function maskJoints(mask: JointMask): ReadonlySet<Joint> {
  switch (mask) {
    case "upper": return UPPER_BODY;
    case "lower": return LOWER_BODY;
    case "head": return HEAD_ONLY;
    case "arms": return ARMS;
    case "legs": return LEGS;
    default: return new Set(JOINTS);
  }
}

export function isJoint(value: string): value is Joint {
  return (JOINTS as readonly string[]).includes(value);
}

export function clampPose(pose: Pose): Pose {
  const joints: Pose["joints"] = {};
  for (const [name, rotation] of Object.entries(pose.joints) as [Joint, Euler][]) {
    const [min, max] = JOINT_LIMITS[name];
    joints[name] = [0, 1, 2].map((axis) => Math.min(max[axis], Math.max(min[axis], rotation[axis]))) as Euler;
  }
  return { ...pose, joints };
}

/** Linear blend in Euler space; adequate for the bounded offsets character poses use. */
export function blendPoses(base: Pose, layer: Pose, weight: number, joints?: ReadonlySet<Joint>, additive = false): Pose {
  const w = Math.min(1, Math.max(0, weight));
  if (w === 0) return base;
  const result: Pose = { joints: { ...base.joints }, root: base.root, rootYaw: base.rootYaw };
  for (const [name, rotation] of Object.entries(layer.joints) as [Joint, Euler][]) {
    if (joints && !joints.has(name)) continue;
    const from = base.joints[name] ?? [0, 0, 0];
    result.joints[name] = additive
      ? [from[0] + rotation[0] * w, from[1] + rotation[1] * w, from[2] + rotation[2] * w]
      : [from[0] + (rotation[0] - from[0]) * w, from[1] + (rotation[1] - from[1]) * w, from[2] + (rotation[2] - from[2]) * w];
  }
  if (!joints || joints.has("hips")) {
    if (layer.root) {
      const from = base.root ?? [0, 0, 0];
      result.root = additive ? [from[0] + layer.root[0] * w, from[1] + layer.root[1] * w, from[2] + layer.root[2] * w]
        : [from[0] + (layer.root[0] - from[0]) * w, from[1] + (layer.root[1] - from[1]) * w, from[2] + (layer.root[2] - from[2]) * w];
    }
    if (layer.rootYaw !== undefined) {
      const from = base.rootYaw ?? 0;
      result.rootYaw = additive ? from + layer.rootYaw * w : from + (layer.rootYaw - from) * w;
    }
  }
  return result;
}
