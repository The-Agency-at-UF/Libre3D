import * as THREE from "three";

/**
 * Aims a raycaster through a point of the view (-1 to 1), from the near plane when that's behind the
 * camera (orthographicNear). Three starts an orthographic ray at the camera, which would miss
 * whatever is drawn behind it.
 */
export const aimRaycaster = (raycaster: THREE.Raycaster, pointer: THREE.Vector2, camera: THREE.Camera): void => {
  // The prototype's, as the move gizmo's raycaster has this function in its place.
  THREE.Raycaster.prototype.setFromCamera.call(raycaster, pointer, camera);
  if (camera instanceof THREE.OrthographicCamera && camera.near < 0) {
    raycaster.ray.origin.addScaledVector(raycaster.ray.direction, camera.near);
  }
};

/** Whether an object is drawn: it and everything it's in are visible. */
export const isShown = (object: THREE.Object3D | null): boolean => object === null || (object.visible && isShown(object.parent));

/** How near a line (a light's helper, a camera's frustum) a click has to be, in pixels on screen. */
const LINE_REACH_PX = 6;

// The world size of a pixel, at a distance from the camera.
const pixelSize = (camera: THREE.Camera, distance: number, canvasHeight: number): number => {
  if (camera instanceof THREE.OrthographicCamera) return (camera.top - camera.bottom) / camera.zoom / canvasHeight;
  const { fov, zoom } = camera as THREE.PerspectiveCamera;
  return (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2) * distance) / zoom / canvasHeight;
};

/**
 * The entity under a point of the canvas: the deepest object tagged with an entity ID that's hit
 * first, or null on a miss. `targets` are the objects to try (their children too). Shared by
 * editor clicks (useViewportRaycaster) and Play's clicks (useViewportPlay). `skipEditorOnly`
 * ignores hits on the editor's own objects, such as a light's helper, which Play doesn't show, and
 * allows locked ones, a lock being against editing. Raycasting itself checks neither visibility nor
 * locks, and a hidden or locked object is reached through the group it's in.
 */
export const pickEntityAt = (
  raycaster: THREE.Raycaster,
  camera: THREE.Camera,
  canvas: HTMLCanvasElement,
  targets: THREE.Object3D[],
  clientX: number,
  clientY: number,
  skipEditorOnly = false,
): string | null => {
  const rect = canvas.getBoundingClientRect();
  const pointer = new THREE.Vector2(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
  aimRaycaster(raycaster, pointer, camera);
  // Three takes one distance for lines at any depth: the farthest line's here, then each hit's own below.
  raycaster.params.Line.threshold = LINE_REACH_PX * pixelSize(camera, (camera as THREE.PerspectiveCamera).far, rect.height);

  for (const intersection of raycaster.intersectObjects(targets, true)) {
    if (!isShown(intersection.object)) continue;
    if (
      intersection.object instanceof THREE.Line &&
      raycaster.ray.distanceToPoint(intersection.point) > LINE_REACH_PX * pixelSize(camera, intersection.distance, rect.height)
    ) continue;

    let hitObject: THREE.Object3D | null = intersection.object;
    let isEditorOnly = false;
    while (hitObject && !hitObject.userData.entityId) {
      isEditorOnly ||= !!hitObject.userData.editorOnly;
      hitObject = hitObject.parent;
    }
    if (skipEditorOnly ? isEditorOnly : hitObject?.userData.locked) continue;
    return hitObject?.userData.entityId ?? null;
  }
  return null;
};
