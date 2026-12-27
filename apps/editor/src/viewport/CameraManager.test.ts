import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { DEFAULT_CAMERA_PROFILE } from "../scene/defaults";
import { CameraManager } from "./CameraManager";
import { aimRaycaster } from "./pickEntity";

const profile = { ...DEFAULT_CAMERA_PROFILE, zoom: 0.5 };

// Whether a world point is between the camera's near and far planes.
const isDrawn = (camera: THREE.Camera, point: THREE.Vector3) => Math.abs(point.clone().project(camera).z) <= 1;

const orthographic = (changes = {}) => {
  const manager = new CameraManager({ ...profile, ...changes }, "orthographic", 1);
  manager.syncWithProfile({ ...profile, ...changes }, new THREE.Vector3());
  const camera = manager.orthographicCamera;
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  return { manager, camera };
};

describe("the orthographic near plane", () => {
  // The floor at the bottom of the view at 50%, which is behind the camera's own plane.
  const floor = new THREE.Vector3(0, 0, 18);

  it("draws the floor behind the camera", () => {
    expect(isDrawn(orthographic().camera, floor)).toBe(true);
  });

  it("draws it whatever the profile's clip distances", () => {
    expect(isDrawn(orthographic({ near: 0.5 }).camera, floor)).toBe(true);
    expect(isDrawn(orthographic({ near: 20, far: 10 }).camera, floor)).toBe(true);
  });

  it("leaves the perspective camera's at the profile's", () => {
    expect(orthographic().manager.perspectiveCamera.near).toBe(profile.near);
  });

  it("lets a ray hit what's drawn behind the camera", () => {
    const { camera } = orthographic();
    const box = new THREE.Mesh(new THREE.BoxGeometry());
    box.position.copy(floor);
    box.updateMatrixWorld(true);
    const at = floor.clone().project(camera);
    const raycaster = new THREE.Raycaster();

    aimRaycaster(raycaster, new THREE.Vector2(at.x, at.y), camera);

    expect(raycaster.intersectObject(box)).not.toHaveLength(0);
  });
});
