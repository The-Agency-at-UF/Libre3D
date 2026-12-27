import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { pickEntityAt } from "./pickEntity";

const HEIGHT = 1000;
const canvas = { getBoundingClientRect: () => ({ left: 0, top: 0, width: HEIGHT, height: HEIGHT }) } as HTMLCanvasElement;

const perspective = (distance: number) => {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.position.z = distance;
  camera.updateMatrixWorld(true);
  return camera;
};

const orthographic = (zoom: number) => {
  const camera = new THREE.OrthographicCamera(-5, 5, 5, -5, -1000, 1000);
  camera.zoom = zoom;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
};

const tagged = <T extends THREE.Object3D>(object: T, entityId: string, children: THREE.Object3D[] = []): T => {
  object.userData.entityId = entityId;
  if (children.length) object.add(...children);
  object.updateMatrixWorld(true);
  return object;
};

const box = () => new THREE.Mesh(new THREE.BoxGeometry());
const pick = (camera: THREE.Camera, targets: THREE.Object3D[], x = HEIGHT / 2, isPlay = false) =>
  pickEntityAt(new THREE.Raycaster(), camera, canvas, targets, x, HEIGHT / 2, isPlay);

describe("pickEntityAt", () => {
  it("passes through what's in a hidden group", () => {
    const child = tagged(box(), "child");
    const group = tagged(new THREE.Group(), "group", [child]);
    expect(pick(perspective(10), [group, child])).toBe("child");
    group.visible = false;
    expect(pick(perspective(10), [group, child])).toBeNull();
  });

  it("passes through a locked object to what's behind it, except in Play", () => {
    const locked = tagged(box(), "locked");
    locked.userData.locked = true;
    const group = tagged(new THREE.Group(), "group", [locked]);
    const behind = box();
    behind.position.z = -3;
    const targets = [group, tagged(behind, "behind")];
    expect(pick(perspective(10), targets)).toBe("behind");
    expect(pick(perspective(10), targets, HEIGHT / 2, true)).toBe("locked");
  });

  it("hits a line from the same few pixels away at any distance or zoom", () => {
    const line = tagged(
      new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 1, 0)])),
      "line",
    );
    for (const camera of [perspective(3), perspective(100), orthographic(0.1), orthographic(5)]) {
      expect(pick(camera, [line], HEIGHT / 2 + 4)).toBe("line");
      expect(pick(camera, [line], HEIGHT / 2 + 12)).toBeNull();
    }
  });
});
