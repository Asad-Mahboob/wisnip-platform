export function createSkinnedModelFixture(): ArrayBuffer {
  const positions = new Float32Array([
    -0.25, 0, 0, 0.25, 0, 0, -0.25, 1, 0, 0.25, 1, 0, -0.25, 2, 0, 0.25, 2, 0,
  ]);

  const joints = new Uint16Array([
    0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
  ]);

  const weights = new Float32Array([
    1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0, 0.5, 0.5, 0, 0, 1, 0, 0, 0, 1, 0, 0,
    0,
  ]);

  const indices = new Uint16Array([0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4]);

  const inverseBindMatrices = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,

    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1,
  ]);

  const animationTimes = new Float32Array([0, 1, 2]);

  const angle = Math.PI / 4;

  const rotations = new Float32Array([
    0,
    0,
    0,
    1,

    0,
    0,
    Math.sin(angle / 2),
    Math.cos(angle / 2),

    0,
    0,
    0,
    1,
  ]);

  const arrays = [
    positions,
    joints,
    weights,
    indices,
    inverseBindMatrices,
    animationTimes,
    rotations,
  ];

  const align = (size: number) => Math.ceil(size / 4) * 4;

  let binaryLength = 0;

  const bufferViews = arrays.map((array) => {
    const view = {
      buffer: 0,
      byteOffset: binaryLength,
      byteLength: array.byteLength,
    };

    binaryLength += align(array.byteLength);

    return view;
  });

  const binary = new Uint8Array(binaryLength);

  arrays.forEach((array, index) => {
    binary.set(
      new Uint8Array(array.buffer, array.byteOffset, array.byteLength),
      bufferViews[index].byteOffset,
    );
  });

  const gltf = {
    asset: {
      version: "2.0",
      generator: "Wisnip Test Fixture",
    },

    scene: 0,

    scenes: [
      {
        nodes: [0, 2],
      },
    ],

    nodes: [
      {
        name: "RootBone",
        children: [1],
      },
      {
        name: "UpperBone",
        translation: [0, 1, 0],
      },
      {
        name: "SkinnedBody",
        mesh: 0,
        skin: 0,
      },
    ],

    skins: [
      {
        inverseBindMatrices: 4,
        skeleton: 0,
        joints: [0, 1],
      },
    ],

    meshes: [
      {
        primitives: [
          {
            attributes: {
              POSITION: 0,
              JOINTS_0: 1,
              WEIGHTS_0: 2,
            },
            indices: 3,
            material: 0,
          },
        ],
      },
    ],

    materials: [
      {
        doubleSided: true,

        pbrMetallicRoughness: {
          baseColorFactor: [0.25, 0.55, 0.95, 1],
          metallicFactor: 0,
          roughnessFactor: 0.8,
        },
      },
    ],

    animations: [
      {
        name: "Bend",

        samplers: [
          {
            input: 5,
            output: 6,
            interpolation: "LINEAR",
          },
        ],

        channels: [
          {
            sampler: 0,
            target: {
              node: 1,
              path: "rotation",
            },
          },
        ],
      },
    ],

    buffers: [
      {
        byteLength: binaryLength,
      },
    ],

    bufferViews,

    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 6,
        type: "VEC3",
        min: [-0.25, 0, 0],
        max: [0.25, 2, 0],
      },
      {
        bufferView: 1,
        componentType: 5123,
        count: 6,
        type: "VEC4",
      },
      {
        bufferView: 2,
        componentType: 5126,
        count: 6,
        type: "VEC4",
      },
      {
        bufferView: 3,
        componentType: 5123,
        count: 12,
        type: "SCALAR",
      },
      {
        bufferView: 4,
        componentType: 5126,
        count: 2,
        type: "MAT4",
      },
      {
        bufferView: 5,
        componentType: 5126,
        count: 3,
        type: "SCALAR",
        min: [0],
        max: [2],
      },
      {
        bufferView: 6,
        componentType: 5126,
        count: 3,
        type: "VEC4",
      },
    ],
  };

  const json = new TextEncoder().encode(JSON.stringify(gltf));

  const jsonLength = align(json.byteLength);

  const totalLength = 12 + 8 + jsonLength + 8 + binaryLength;

  const buffer = new ArrayBuffer(totalLength);

  const view = new DataView(buffer);

  const output = new Uint8Array(buffer);

  view.setUint32(0, 0x46546c67, true);

  view.setUint32(4, 2, true);

  view.setUint32(8, totalLength, true);

  view.setUint32(12, jsonLength, true);

  view.setUint32(16, 0x4e4f534a, true);

  output.fill(0x20, 20, 20 + jsonLength);

  output.set(json, 20);

  const binaryHeader = 20 + jsonLength;

  view.setUint32(binaryHeader, binaryLength, true);

  view.setUint32(binaryHeader + 4, 0x004e4942, true);

  output.set(binary, binaryHeader + 8);

  return buffer;
}
