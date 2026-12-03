import type { ResourceAuthoring } from "../../resources/authoring";

export function structuredResourceSource(authoring: ResourceAuthoring): string {
  return [
    'import * as THREE from "three";',
    'const components = ' + JSON.stringify(authoring.components) + ';',
    `
export function createResourceInstance() {
  const root = new THREE.Group();
  const nodes = new Map();
  const meshes = [];
  for (const definition of components) {
    let node;
    if (definition.kind === "mesh") {
      const shape = definition.geometry;
      let geometry;
      switch (shape.kind) {
        case "box": geometry = new THREE.BoxGeometry(shape.width, shape.height, shape.depth); break;
        case "sphere": geometry = new THREE.SphereGeometry(shape.radius, 32, 16); break;
        case "cylinder": geometry = new THREE.CylinderGeometry(shape.radius, shape.radius, shape.height, 32); break;
      }
      const material = new THREE.MeshStandardMaterial({
        ...definition.material, transparent: definition.material.opacity < 1,
      });
      node = new THREE.Mesh(geometry, material);
      node.castShadow = true;
      node.receiveShadow = true;
      meshes.push(node);
    } else if (definition.kind === "light") {
      node = new THREE.PointLight(definition.color, definition.intensity);
    } else {
      node = definition.kind === "bone" ? new THREE.Bone() : new THREE.Group();
    }
    node.name = definition.name;
    node.position.fromArray(definition.position);
    node.rotation.set(...definition.rotation);
    node.scale.fromArray(definition.scale);
    node.visible = definition.visible;
    nodes.set(definition.id, node);
  }
  for (const { id, parentId } of components) {
    (parentId === null ? root : nodes.get(parentId)).add(nodes.get(id));
  }
  return {
    root, nodes,
    dispose() {
      root.removeFromParent();
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      root.clear();
      nodes.clear();
    },
  };
}
export default createResourceInstance;
`,
  ].join("\n");
}
