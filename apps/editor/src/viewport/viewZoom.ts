import * as THREE from "three";
import { DEFAULT_CAMERA_PROFILE } from "../scene/defaults";

/** How far the default view is from its target: 100% in perspective. */
export const DEFAULT_VIEW_DISTANCE = Math.hypot(...DEFAULT_CAMERA_PROFILE.position);

/** The zoom label's percentage for a view: by distance from the target in perspective, by the camera's zoom in orthographic. */
export const viewZoomPercent = (camera: THREE.Camera, target: THREE.Vector3): number => {
  const zoom =
    camera instanceof THREE.OrthographicCamera ? camera.zoom : DEFAULT_VIEW_DISTANCE / camera.position.distanceTo(target);
  return Math.max(10, Math.min(500, Math.round(zoom * 100)));
};
