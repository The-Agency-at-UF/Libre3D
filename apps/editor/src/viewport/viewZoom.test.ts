import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { DEFAULT_CAMERA_PROFILE } from "../scene/defaults";
import { viewZoomPercent } from "./viewZoom";

const origin = new THREE.Vector3();

describe("viewZoomPercent", () => {
  it("goes by distance from the target in perspective", () => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(...DEFAULT_CAMERA_PROFILE.position);
    expect(viewZoomPercent(camera, origin)).toBe(100);
    camera.position.multiplyScalar(2);
    expect(viewZoomPercent(camera, origin)).toBe(50);
  });

  it("goes by the camera's zoom in orthographic, wherever it is", () => {
    const camera = new THREE.OrthographicCamera();
    camera.position.set(0, 0, 500);
    camera.zoom = 0.3;
    expect(viewZoomPercent(camera, origin)).toBe(30);
  });

  it("stays between 10% and 500%, also right at the target", () => {
    const camera = new THREE.PerspectiveCamera();
    expect(viewZoomPercent(camera, origin)).toBe(500);
    camera.position.set(0, 0, 5000);
    expect(viewZoomPercent(camera, origin)).toBe(10);
  });
});
