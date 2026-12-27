/**
 * PURPOSE: Interactive vector pen drawing and path editing inside the 3D viewport canvas.
 * Handles mouse gestures (click to add/close, drag for Bézier handles, Alt/Shift constraints),
 * drawing plane raycasting, point selection, and committing drawn paths/shapes to the store.
 */

import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { SceneRenderer } from "../rendererSettings";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { useEditorStore, type Entity, type PenToolState } from "../../store/useEditorStore";
import { getEntityIndex, isEffectivelyLocked } from "../../scene/entityIndex";
import { getEntityWorldMatrix } from "../../utils/entityTransforms";
import type { PathData, PathPoint } from "../../paths/pathGeometry";
import {
  appendPoint,
  deletePoint,
  deletePoints,
  dragOutHandles,
  drawingPlane,
  insertPoint,
  moveHandle,
  nearestOnCurve,
  nearestScreenPoint,
  projectOntoPlane,
  setPointMode,
  shiftPoints,
  visibleHandles,
  type HandleSide,
} from "../../paths/pathEditing";
import { removeContour, replaceContour, shapeContours } from "../../paths/shapeGeometry";
import { PathEditOverlay } from "../PathEditOverlay";
import type { ObjectManager } from "../ObjectManager";
import { aimRaycaster } from "../pickEntity";

const PICK_RADIUS = 8; // pixels from a dot's centre that still pick it
const DRAG_THRESHOLD = 3; // pixels a press moves before it's a drag

type Vector = [number, number, number];

// One press-drag-release of the pen. `move` and `end` see the pointer while it's down.
interface Gesture {
  start: THREE.Vector2;
  moved: boolean;
  move: (event: PointerEvent) => void;
  end?: () => void;
}

const DRAWING: PenToolState = { mode: "draw", pathId: null, selectedPoints: [] };

// The selection with `index` added, or taken out when it's already in.
const toggled = (indices: number[], index: number): number[] =>
  indices.includes(index) ? indices.filter((each) => each !== index) : [...indices, index];
// The pen on between drawings, still drawing what it was (a shape or a path).
const drawingNext = (): PenToolState => ({ ...DRAWING, draws: store().penTool?.draws });

const toTuple = (vector: THREE.Vector3): Vector => [vector.x, vector.y, vector.z];
const toVector3 = (vector: Vector) => new THREE.Vector3(...vector);
const store = () => useEditorStore.getState();
// Through the index: the pen looks its path up every frame while it's on.
const findEntity = (id: string | null): Entity | undefined => (id ? getEntityIndex(store().entities).byId.get(id) : undefined);

const findPath = (id: string | null): (Entity & { path: PathData }) | null => {
  const entity = findEntity(id);
  return entity?.type === "path" && entity.path ? (entity as Entity & { path: PathData }) : null;
};

// The shape or path being drawn and its outline: a drawn shape has one outline, its first region's;
// a path's is its curve.
const findDrawn = (id: string | null): { entity: Entity; outline: PathData } | null => {
  const entity = findEntity(id);
  const outline = entity?.type === "shape" ? entity.shape?.regions[0]?.outline : entity?.type === "path" ? entity.path : undefined;
  return entity && outline ? { entity, outline } : null;
};

// What editing works on: a path's one curve, or a shape's closed outlines (shapeContours), each
// edited like a closed path. `write` replaces one contour; `remove` takes one away (a shape loses
// that outline, or the whole object goes when nothing would be left).
interface Editable {
  entity: Entity;
  contours: PathData[];
  minPoints: number; // a contour with fewer draws nothing
  write: (contour: number, path: PathData) => void;
  remove: (contour: number) => void;
}

const findEditable = (id: string | null): Editable | null => {
  const path = findPath(id);
  if (path) {
    return {
      entity: path,
      contours: [path.path],
      minPoints: 2,
      write: (_, next) => store().updatePath(path.id, next),
      remove: () => store().removeEntity([path.id]),
    };
  }
  const entity = findEntity(id);
  const shape = entity?.type === "shape" ? entity.shape : undefined;
  if (!entity || !shape) return null;
  return {
    entity,
    contours: shapeContours(shape),
    minPoints: 3,
    write: (contour, next) => store().updateShape(entity.id, replaceContour(shape, contour, next)),
    remove: (contour) => {
      const next = removeContour(shape, contour);
      if (next) store().updateShape(entity.id, next);
      else store().removeEntity([entity.id]);
    },
  };
};

/**
 * Starts editing a path's or shape's points (double-click it, or Enter with it selected). Not for a
 * locked one, and not while view only or playing (setPenTool refuses). Returns whether editing started.
 */
export function editPath(pathId: string): boolean {
  if (!findEditable(pathId) || isEffectivelyLocked(store().entities, pathId)) return false;
  store().setPenTool({ mode: "edit", pathId, selectedPoints: [] });
  return store().penTool?.mode === "edit";
}

/**
 * ============================================================================
 * useViewportPenTool — drawing and editing paths in the viewport (B2)
 * ============================================================================
 *
 * The pen (`penTool` in the store) draws a shape's outline a point at a time: click for a corner,
 * press and drag for a smooth point. Points land on a plane through the orbit target facing the axis
 * nearest the view; the first point fixes the plane, and the shape is turned so its own XY plane
 * (where a shape is flat) lies on it. The shape entity is made by the second point (one point draws
 * nothing), with its origin at the orbit target, and each point after that is one undo step. It fills
 * as it's drawn. Clicking the first point closes the outline; clicking the last point, Enter or
 * Escape finishes it (closing it, since a shape's outlines are closed, and moving its origin to its
 * middle), and the pen stays on for the next one. Backspace takes the last point back. Convert to
 * Path makes a tube of a shape.
 * The Path pen (`draws: "path"`) draws a tube path the same way, unturned and in 3D on the plane;
 * finishing it leaves it open, and it's made at its second point like a shape.
 * While the pen is on, a dot under the cursor shows where the next click puts a point, or the
 * point a click closes or finishes at.
 *
 * Editing (`editPath`) shows one path's points. Drag a point or a handle across the view (on the
 * plane through it facing the path's own axis nearest the view, so it keeps its depth); Alt-drag a
 * handle to move it alone. Click the curve to add a point there, double-click a point to switch it
 * between smooth and corner, Delete to remove it. Shift-click picks several points, and so does a
 * drag away from the points (a box; with Shift it adds to them); a drag of a picked point moves them
 * all. A click away from the points drops them. The last point picked gets the transform gizmo (moving
 * only), which is how points move in depth. Escape, Enter or a double-click away from the points ends
 * editing; nothing else in the viewport does. The points belong to
 * the path, not to a state, and are placed from the path as it's shown, so editing works in any state.
 * A shape is edited the same way, one closed outline at a time (`contour`): its other outlines show
 * their points and curves, and picking one of those edits that outline. A shape stays flat (Z = 0).
 *
 * Pointer events: the pen listens on the canvas's container in the capture phase and stops the
 * presses it uses there, before the camera controls and click selection on the canvas see them.
 * Alt-drag (orbit, unless it's on a handle), Space-drag and the middle button (pan), and presses on
 * the transform gizmo go through untouched. Keys: a capture listener on window takes the pen's keys
 * before useHotkeys (and the Edit Event panel's Escape) see them.
 *
 * Undo: a gesture's first write records its step and history pauses until the pointer is up, as the
 * transform gizmo does. Drags write at most once a frame.
 */
export function useViewportPenTool(
  // Filled here: updates the overlay before each render (ViewportCanvas runs it, like Play's frame).
  frameRef: React.MutableRefObject<(() => void) | null>,
  cameraRef: React.RefObject<THREE.Camera>,
  rendererRef: React.RefObject<SceneRenderer | null>,
  scene: THREE.Scene,
  objectManager: ObjectManager,
  orbitControlsRef: React.RefObject<OrbitControls | null>,
  transformControlsRef: React.RefObject<TransformControls | null>,
) {
  // What the transform gizmo holds while a point is picked: placed on the point each frame, and its
  // drags written back to the point. ViewportCanvas attaches the gizmo to it.
  const anchorProxyRef = useRef(new THREE.Object3D());

  useEffect(() => {
    const renderer = rendererRef.current;
    const container = renderer?.domElement.parentElement;
    if (!renderer || !container) return;
    const canvas = renderer.domElement;

    const overlay = new PathEditOverlay();
    scene.add(overlay.object);
    const anchorProxy = anchorProxyRef.current;
    anchorProxy.userData.editorOnly = true; // never exported — see hideEditorOnlyObjects
    scene.add(anchorProxy);
    const raycaster = new THREE.Raycaster();

    // The pen's own state, beside the store's: a shape's first point before the shape exists (with
    // the origin and turn the shape will get), the plane it's drawn on, the cursor, and the gesture.
    let draft: { origin: THREE.Vector3; rotation: THREE.Quaternion; point: PathPoint } | null = null;
    let plane: THREE.Plane | null = null;
    let cursor: THREE.Vector2 | null = null;
    let gesture: Gesture | null = null;
    let historyPaused = false;
    let pendingMove: PointerEvent | null = null;
    let moveFrame = 0;
    let isSpacePressed = false;
    let isAltPressed = false;
    let isOrbiting = false;

    // -- Where things are --------------------------------------------------------------------

    const canvasRect = () => canvas.getBoundingClientRect();

    const rayAt = (clientX: number, clientY: number) => {
      const rect = canvasRect();
      const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      aimRaycaster(raycaster, ndc, cameraRef.current);
      return raycaster.ray;
    };

    // A world position on screen, in client pixels, or null when it's behind the camera.
    const toScreen = (world: THREE.Vector3): THREE.Vector2 | null => {
      const ndc = world.clone().project(cameraRef.current);
      if (ndc.z > 1 || ndc.z < -1) return null;
      const rect = canvasRect();
      return new THREE.Vector2(rect.left + ((ndc.x + 1) / 2) * rect.width, rect.top + ((1 - ndc.y) / 2) * rect.height);
    };

    const viewDirection = () => cameraRef.current.getWorldDirection(new THREE.Vector3());
    const orbitTarget = () => orbitControlsRef.current?.target.clone() ?? new THREE.Vector3();

    // The path's world matrix as it's shown (its state, its parents). Before ViewportCanvas has made
    // its Three object (the frame after addShape), from the store.
    const pathMatrix = (id: string): THREE.Matrix4 => {
      const object = objectManager.getObject(id);
      if (!object) return getEntityWorldMatrix(store().entities, id);
      object.updateWorldMatrix(true, false);
      return object.matrixWorld.clone();
    };

    // The outline being drawn, as a path and its matrix: the store's shape's, or the lone first point's.
    const drawnPath = (): { path: PathData; matrix: THREE.Matrix4; id: string | null } | null => {
      const pen = store().penTool;
      if (pen?.mode !== "draw") return null;
      const drawn = findDrawn(pen.pathId);
      if (drawn) return { path: drawn.outline, matrix: pathMatrix(drawn.entity.id), id: drawn.entity.id };
      if (draft) return { path: { points: [draft.point], closed: false }, matrix: draftMatrix(draft), id: null };
      return null;
    };

    // Where the shape will be before it exists: at its origin, turned onto the drawing plane.
    const draftMatrix = ({ origin, rotation }: { origin: THREE.Vector3; rotation: THREE.Quaternion }) =>
      new THREE.Matrix4().compose(origin, rotation, new THREE.Vector3(1, 1, 1));

    const pointWorld = (point: PathPoint, matrix: THREE.Matrix4) => toVector3(point.position).applyMatrix4(matrix);
    const toLocal = (world: THREE.Vector3, matrix: THREE.Matrix4) => world.clone().applyMatrix4(matrix.clone().invert());
    // A handle from its tip's world position, relative to its point in the path's space.
    const handleToLocal = (tipWorld: THREE.Vector3, anchorWorld: THREE.Vector3, matrix: THREE.Matrix4) =>
      toLocal(tipWorld, matrix).sub(toLocal(anchorWorld, matrix));
    const handleTipWorld = (point: PathPoint, side: HandleSide, matrix: THREE.Matrix4) =>
      toVector3(point.position)
        .add(toVector3(side === "in" ? point.handleIn : point.handleOut))
        .applyMatrix4(matrix);
    const rotationOf = (matrix: THREE.Matrix4) => {
      const rotation = new THREE.Quaternion();
      matrix.decompose(new THREE.Vector3(), rotation, new THREE.Vector3());
      return rotation;
    };

    // -- Writing ------------------------------------------------------------------------------

    // The gesture's first write records its undo step; later ones join it (history resumes on up).
    const write = (apply: () => void) => {
      apply();
      if (gesture && !historyPaused) {
        useEditorStore.temporal.getState().pause();
        historyPaused = true;
      }
    };

    const resumeHistory = () => {
      if (!historyPaused) return;
      useEditorStore.temporal.getState().resume();
      historyPaused = false;
    };

    // Replaces the outline of the shape, or the points of the path, being drawn.
    const writeDrawn = (id: string, outline: PathData) => {
      const entity = findDrawn(id)?.entity;
      if (entity?.type === "path") store().updatePath(id, outline);
      else if (entity?.shape) store().updateShape(id, replaceContour(entity.shape, 0, outline));
    };

    // Finishing a shape or path, in the undo step of its last point (written with history paused): a
    // shape's outlines are closed, so it closes (one with under 3 points fills nothing, so it goes),
    // and its origin moves from the orbit target to its middle, so it turns and scales about itself.
    // Called after the store update that ended drawing, not from inside it: zundo would record a write
    // made inside another set as that set's own undo step. Not in Play or while view only (the pen
    // goes off then).
    const closeDrawn = (id: string) => {
      const drawn = findDrawn(id);
      const { readOnlyReason, isPreviewMode, previewingActionId } = store();
      if (!drawn || readOnlyReason || isPreviewMode || previewingActionId) return;
      const isShape = drawn.entity.type === "shape";
      const history = useEditorStore.temporal.getState();
      // Mid-gesture history is paused already, and resumes on up.
      const isTracking = history.isTracking;
      if (isTracking) history.pause();
      if (isShape && drawn.outline.points.length < 3) {
        store().removeEntity([id]);
      } else {
        if (isShape && !drawn.outline.closed) writeDrawn(id, { ...drawn.outline, closed: true });
        store().centerOrigin(id);
      }
      if (isTracking) history.resume();
    };

    // Ends the shape or path being drawn; the pen stays on for the next one.
    const finishPath = () => {
      draft = null;
      plane = null;
      const pen = store().penTool;
      if (pen?.mode === "draw" && pen.pathId) store().setPenTool(drawingNext());
    };

    // Backspace while drawing: takes the last point back. A shape down to one point goes back to
    // being the lone first point (the shape entity goes, since one point draws nothing).
    const removeLastPoint = () => {
      const drawn = drawnPath();
      if (!drawn) return;
      const { path, matrix, id } = drawn;
      if (!id) {
        draft = null;
        plane = null;
      } else if (path.points.length > 2) {
        writeDrawn(id, deletePoint(path, path.points.length - 1));
      } else {
        draft = { origin: new THREE.Vector3().setFromMatrixPosition(matrix), rotation: rotationOf(matrix), point: path.points[0] };
        store().setPenTool(drawingNext());
        store().removeEntity([id]);
      }
    };

    // -- Drawing ------------------------------------------------------------------------------

    // Press-and-drag out of a point being placed: its handles, mirrored, along the drag.
    const dragHandlesGesture = (start: THREE.Vector2, index: number, anchorWorld: THREE.Vector3, then?: () => void): Gesture => ({
      start,
      moved: false,
      move: (event) => {
        const hit = plane && projectOntoPlane(rayAt(event.clientX, event.clientY), plane);
        const drawn = drawnPath();
        if (!hit || !drawn) return;
        const handle = toTuple(handleToLocal(hit, anchorWorld, drawn.matrix));
        if (drawn.id) {
          const id = drawn.id;
          write(() => writeDrawn(id, dragOutHandles(drawn.path, index, handle)));
        } else if (draft) {
          draft.point = dragOutHandles(drawn.path, 0, handle).points[0];
        }
      },
      end: then,
    });

    // What a press at `at` does instead of adding a point: close the path (on its first point, once
    // it has 3) or finish it (on its last point).
    const endAt = (drawn: NonNullable<ReturnType<typeof drawnPath>>, at: THREE.Vector2): { index: number; closes: boolean } | null => {
      const { path, matrix, id } = drawn;
      const screen = path.points.map((point) => toScreen(pointWorld(point, matrix)));
      const picked = nearestScreenPoint(screen, at, PICK_RADIUS);
      if (id && picked === 0 && path.points.length >= 3) return { index: 0, closes: true };
      if (picked === path.points.length - 1) return { index: picked, closes: false };
      return null;
    };

    const startDrawing = (event: PointerEvent): boolean => {
      // Alt-drag orbits, also while drawing.
      if (event.altKey) return false;
      const drawn = drawnPath();
      if (!drawn) plane = drawingPlane(viewDirection(), orbitTarget());
      const hit = plane && projectOntoPlane(rayAt(event.clientX, event.clientY), plane);
      if (!hit) return false;
      const at = new THREE.Vector2(event.clientX, event.clientY);

      if (!drawn) {
        // The shape's own Z (it's flat in its XY plane) faces the plane's way; a path isn't turned.
        const isPath = store().penTool?.draws === "path";
        const rotation = isPath ? new THREE.Quaternion() : new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), plane!.normal);
        const placed = { origin: orbitTarget(), rotation };
        const local = toLocal(hit, draftMatrix(placed));
        if (!isPath) local.setZ(0);
        draft = { ...placed, point: appendPoint({ points: [], closed: false }, toTuple(local)).points[0] };
        gesture = dragHandlesGesture(at, 0, hit);
        return true;
      }

      const { path, matrix, id } = drawn;
      const end = endAt(drawn, at);

      // The first point closes the outline (a drag there shapes its handles), the last one finishes it.
      if (id && end?.closes) {
        gesture = dragHandlesGesture(at, 0, pointWorld(path.points[0], matrix), finishPath);
        write(() => writeDrawn(id, { ...path, closed: true }));
        return true;
      }
      if (end) {
        finishPath();
        return true;
      }

      const next = appendPoint(path, toTuple(toLocal(hit, matrix)));
      if (id) {
        gesture = dragHandlesGesture(at, next.points.length - 1, hit);
        write(() => writeDrawn(id, next));
      } else if (draft) {
        // The second point makes the shape or path.
        const { origin, rotation } = draft;
        draft = null;
        gesture = dragHandlesGesture(at, 1, hit);
        write(() => {
          const euler = new THREE.Euler().setFromQuaternion(rotation, "XYZ");
          const pathId =
            store().penTool?.draws === "path"
              ? store().addPath(toTuple(origin), next)
              : store().addShape(toTuple(origin), [euler.x, euler.y, euler.z], next);
          store().setPenTool({ ...drawingNext(), pathId });
        });
      }
      return true;
    };

    // -- Editing ------------------------------------------------------------------------------

    // The path being edited (a shape's: the outline being edited), and its world matrix as shown.
    const editedPath = () => {
      const pen = store().penTool;
      const editable = pen?.mode === "edit" ? findEditable(pen.pathId) : null;
      if (!pen || !editable) return null;
      const contour = Math.min(pen.contour ?? 0, editable.contours.length - 1);
      return { pen, entity: editable.entity, editable, contour, path: editable.contours[contour], matrix: pathMatrix(editable.entity.id) };
    };

    // Writes one of an object's contours as it is now (a drag reads it again on every move).
    const currentContour = (id: string, contour: number) => findEditable(id)?.contours[contour];
    const writeContour = (id: string, contour: number, path: PathData) => findEditable(id)?.write(contour, path);

    // A drag of a point or a handle tip: it moves on the plane through where it was, facing the
    // path's own axis nearest the view, keeping the distance from the cursor it was grabbed at.
    const dragOnPlane = (
      event: PointerEvent,
      from: THREE.Vector3,
      matrix: THREE.Matrix4,
      apply: (world: THREE.Vector3, event: PointerEvent) => void,
    ): Gesture | null => {
      const dragPlane = drawingPlane(viewDirection(), from, rotationOf(matrix));
      const grabbed = projectOntoPlane(rayAt(event.clientX, event.clientY), dragPlane);
      if (!grabbed) return null;
      const offset = from.clone().sub(grabbed);
      return {
        start: new THREE.Vector2(event.clientX, event.clientY),
        moved: false,
        move: (moveEvent) => {
          const hit = projectOntoPlane(rayAt(moveEvent.clientX, moveEvent.clientY), dragPlane);
          if (hit) apply(hit.add(offset), moveEvent);
        },
      };
    };

    // Drags the points `indices` of one contour together, keeping their spacing as the cursor moves.
    // Released without moving, a press on one point of a larger selection narrows it to that point.
    const dragPoints = (
      event: PointerEvent,
      id: string,
      inContour: number,
      base: PathData,
      indices: number[],
      picked: number,
      narrows: boolean,
    ): Gesture | null => {
      const shown = pathMatrix(id);
      if (!base.points[picked]) return null;
      const from = pointWorld(base.points[picked], shown);
      const origin = toLocal(from, shown);
      const drag = dragOnPlane(event, from, shown, (world) => {
        const delta = toLocal(world, shown).sub(origin);
        write(() => writeContour(id, inContour, shiftPoints(base, indices, toTuple(delta))));
      });
      if (drag) {
        drag.end = () => {
          const pen = store().penTool;
          if (!drag.moved && narrows && pen) store().setPenTool({ ...pen, contour: inContour, selectedPoints: [picked] });
        };
      }
      return drag;
    };

    // A box dragged out away from the points picks the edited contour's points in it (with Shift,
    // they join the ones picked). A click there without a drag drops the picked points (not with Shift).
    const marquee = (event: PointerEvent, edited: NonNullable<ReturnType<typeof editedPath>>): Gesture => {
      const { contour, path, matrix } = edited;
      const adds = event.shiftKey;
      const start = new THREE.Vector2(event.clientX, event.clientY);
      let end = start;
      const container = renderer.domElement.parentElement;
      // Made on the first move, so a click shows no box.
      let el: HTMLDivElement | null = null;

      const showBox = () => {
        if (!el) {
          el = document.createElement("div");
          el.className = "viewport-marquee-select";
          container?.appendChild(el);
        }
        const rect = container?.getBoundingClientRect();
        const left = Math.min(start.x, end.x) - (rect?.left ?? 0);
        const top = Math.min(start.y, end.y) - (rect?.top ?? 0);
        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
        el.style.width = `${Math.abs(end.x - start.x)}px`;
        el.style.height = `${Math.abs(end.y - start.y)}px`;
      };

      const box: Gesture = {
        start,
        moved: false,
        move: (moveEvent) => {
          end = new THREE.Vector2(moveEvent.clientX, moveEvent.clientY);
          showBox();
        },
        end: () => {
          el?.remove();
          const pen = store().penTool;
          if (!pen) return;
          if (!box.moved) {
            if (!adds) store().setPenTool({ ...pen, selectedPoints: [] });
            return;
          }
          const left = Math.min(start.x, end.x), right = Math.max(start.x, end.x);
          const top = Math.min(start.y, end.y), bottom = Math.max(start.y, end.y);
          const inside = path.points.flatMap((point, index) => {
            const at = toScreen(pointWorld(point, matrix));
            return at && at.x >= left && at.x <= right && at.y >= top && at.y <= bottom ? [index] : [];
          });
          const kept = adds ? pen.selectedPoints : [];
          store().setPenTool({ ...pen, contour, selectedPoints: [...kept, ...inside.filter((index) => !kept.includes(index))] });
        },
      };
      return box;
    };

    const startEditing = (event: PointerEvent): boolean => {
      const edited = editedPath();
      if (!edited) return false;
      const { pen, entity, editable, contour, path, matrix } = edited;
      const id = entity.id;
      const at = new THREE.Vector2(event.clientX, event.clientY);
      const selected = pen.selectedPoints;

      // The dot nearest the press, a handle tip or a point (the point on a tie), then the curve. The
      // points are the edited contour's, else a shape's other outlines' (picking one edits that
      // outline). Alt-drag takes only handles, and moves one alone; anywhere else, it orbits.
      const handles = visibleHandles(path, selected);
      const tips = handles.map(({ index, side }) => handleTipWorld(path.points[index], side, matrix));
      const tipsOnScreen = tips.map(toScreen);
      const pickedHandle = nearestScreenPoint(tipsOnScreen, at, PICK_RADIUS);
      const others = editable.contours.map((_, i) => i).filter((i) => i !== contour);
      let picked: { inContour: number; index: number; distance: number } | null = null;
      for (const inContour of event.altKey ? [] : [contour, ...others]) {
        const onScreen = editable.contours[inContour].points.map((point) => toScreen(pointWorld(point, matrix)));
        const index = nearestScreenPoint(onScreen, at, PICK_RADIUS);
        if (index === null) continue;
        picked = { inContour, index, distance: onScreen[index]!.distanceTo(at) };
        break;
      }

      if (pickedHandle !== null && !(picked && picked.distance <= tipsOnScreen[pickedHandle]!.distanceTo(at))) {
        const { index, side } = handles[pickedHandle];
        gesture = dragOnPlane(event, tips[pickedHandle], matrix, (tip, moveEvent) => {
          const current = currentContour(id, contour);
          if (!current?.points[index]) return;
          const shown = pathMatrix(id);
          const handle = toTuple(handleToLocal(tip, pointWorld(current.points[index], shown), shown));
          write(() => writeContour(id, contour, moveHandle(current, index, side, handle, event.altKey || moveEvent.altKey)));
        });
        return true;
      }
      if (event.altKey) return false;

      if (picked) {
        const { inContour, index: pickedPoint } = picked;
        const curve = editable.contours[inContour];
        const sameContour = inContour === contour;
        // Shift toggles a point in the selection; it doesn't drag.
        if (event.shiftKey && sameContour) {
          store().setPenTool({ ...pen, selectedPoints: toggled(selected, pickedPoint) });
          return true;
        }
        // A point already in the selection drags the whole selection; any other point is picked alone.
        const inSelection = sameContour && selected.includes(pickedPoint);
        if (!inSelection) store().setPenTool({ ...pen, contour: inContour, selectedPoints: [pickedPoint] });
        gesture = dragPoints(event, id, inContour, curve, inSelection ? selected : [pickedPoint], pickedPoint, inSelection);
        return true;
      }

      // The dots sit on the gizmo (a point's handles near its plane handles), so they come first;
      // anywhere else on the gizmo is the gizmo's.
      if (transformControlsRef.current?.axis) return false;

      // On the curve: a new point there, which the same press can drag. With Shift, a box starts instead.
      if (!event.shiftKey) {
        for (const inContour of [contour, ...others]) {
          const curve = editable.contours[inContour];
          const onCurve = nearestOnCurve(curve, (local) => toScreen(local.clone().applyMatrix4(matrix)), at, PICK_RADIUS);
          if (!onCurve) continue;
          const { path: next, index } = insertPoint(curve, onCurve.segment, onCurve.t);
          gesture = dragPoints(event, id, inContour, next, [index], index, false);
          write(() => writeContour(id, inContour, next));
          store().setPenTool({ ...pen, contour: inContour, selectedPoints: [index] });
          return true;
        }
      }

      // Anywhere else (the object's fill, other objects, empty space) stays in editing: a drag boxes
      // points, a click drops the picked ones. Escape, Enter or a double-click there ends editing.
      gesture = marquee(event, edited);
      return true;
    };

    // Double-clicking a point switches it between smooth and corner; double-clicking away from the
    // points, their handles and the gizmo ends editing (the path stays selected).
    const onDoubleClick = (event: MouseEvent) => {
      const edited = editedPath();
      if (!edited || event.target !== canvas) return;
      event.stopPropagation();
      const { pen, editable, contour, path, matrix } = edited;
      const at = new THREE.Vector2(event.clientX, event.clientY);
      const index = nearestScreenPoint(path.points.map((point) => toScreen(pointWorld(point, matrix))), at, PICK_RADIUS);
      if (index === null) {
        const tips = visibleHandles(path, pen.selectedPoints).map(({ index, side }) => toScreen(handleTipWorld(path.points[index], side, matrix)));
        if (nearestScreenPoint(tips, at, PICK_RADIUS) === null && !transformControlsRef.current?.axis) store().setPenTool(null);
        return;
      }
      editable.write(contour, setPointMode(path, index, path.points[index].mode === "smooth" ? "corner" : "smooth"));
    };

    // Delete while editing: the selected points go, and the points around them join. A path left with
    // one point draws nothing, so it goes too; so does a shape's outline left with two (and the shape
    // when that was its last).
    const deleteSelectedPoint = () => {
      const edited = editedPath();
      const selected = edited?.pen.selectedPoints ?? [];
      if (!edited || selected.length === 0) return;
      const { pen, editable, contour, path } = edited;
      if (path.points.length - selected.length < editable.minPoints) {
        editable.remove(contour);
        if (findEditable(pen.pathId)) store().setPenTool({ ...pen, contour: 0, selectedPoints: [] });
        return;
      }
      editable.write(contour, deletePoints(path, selected));
      store().setPenTool({ ...pen, selectedPoints: [] });
    };

    // The gizmo on the picked points: its drag moves them together, by how far the gizmo has moved
    // since the drag began (one undo step, as for objects).
    const transformControls = transformControlsRef.current;
    let isGizmoPaused = false;
    let gizmoStart: { contour: number; base: PathData; indices: number[]; origin: THREE.Vector3 } | null = null;
    const onGizmoChange = () => {
      const edited = editedPath();
      if (transformControls?.object !== anchorProxy || !edited || !gizmoStart) return;
      const { editable, matrix } = edited;
      const delta = toLocal(anchorProxy.position, matrix).sub(gizmoStart.origin);
      editable.write(gizmoStart.contour, shiftPoints(gizmoStart.base, gizmoStart.indices, toTuple(delta)));
      if (transformControls.dragging && !isGizmoPaused) {
        useEditorStore.temporal.getState().pause();
        isGizmoPaused = true;
      }
    };
    // useViewportControls resumes history when any gizmo drag ends.
    const onGizmoDragging = (event: { value: unknown }) => {
      if (!event.value) {
        isGizmoPaused = false;
        gizmoStart = null;
        return;
      }
      const edited = editedPath();
      if (!edited || edited.pen.selectedPoints.length === 0) return;
      const { contour, path, matrix, pen } = edited;
      gizmoStart = { contour, base: path, indices: pen.selectedPoints, origin: toLocal(anchorProxy.position, matrix) };
    };
    transformControls?.addEventListener("objectChange", onGizmoChange);
    transformControls?.addEventListener("dragging-changed", onGizmoDragging);

    // -- Pointer ------------------------------------------------------------------------------

    const applyMove = () => {
      moveFrame = 0;
      const event = pendingMove;
      pendingMove = null;
      if (!event || !gesture) return;
      if (!gesture.moved && gesture.start.distanceTo(new THREE.Vector2(event.clientX, event.clientY)) < DRAG_THRESHOLD) return;
      gesture.moved = true;
      gesture.move(event);
    };

    const onGestureMove = (event: PointerEvent) => {
      pendingMove = event;
      if (!moveFrame) moveFrame = window.requestAnimationFrame(applyMove);
    };

    const onGestureEnd = () => {
      window.removeEventListener("pointermove", onGestureMove);
      window.removeEventListener("pointerup", onGestureEnd);
      window.removeEventListener("pointercancel", onGestureEnd);
      if (moveFrame) {
        window.cancelAnimationFrame(moveFrame);
        applyMove();
      }
      const ended = gesture;
      gesture = null;
      ended?.end?.();
      resumeHistory();
    };

    const onPointerDown = (event: PointerEvent) => {
      const pen = store().penTool;
      if (!pen || event.target !== canvas || event.button !== 0 || gesture) return;
      // Space-drag pans.
      if (isSpacePressed) return;

      const handled = pen.mode === "draw" ? startDrawing(event) : startEditing(event);
      if (!handled) return;
      // Ours: the camera controls and click selection on the canvas don't see it.
      event.stopPropagation();
      event.preventDefault();
      if (!gesture) return;
      window.addEventListener("pointermove", onGestureMove);
      window.addEventListener("pointerup", onGestureEnd);
      window.addEventListener("pointercancel", onGestureEnd);
    };

    const onHover = (event: PointerEvent) => {
      cursor = event.target === canvas ? new THREE.Vector2(event.clientX, event.clientY) : null;
      isAltPressed = event.altKey;
    };
    const onLeave = () => {
      cursor = null;
    };

    // -- Keys ---------------------------------------------------------------------------------

    const isTyping = () => {
      const active = document.activeElement;
      return !!active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.getAttribute("contenteditable") === "true");
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === "Space") isSpacePressed = true;
      if (event.key === "Alt") isAltPressed = true;
      const pen = store().penTool;
      if (!pen || isTyping() || event.ctrlKey || event.metaKey || event.altKey) return;

      let handled = false;
      if (pen.mode === "draw") {
        const isDrawing = !!drawnPath();
        if (event.key === "Enter" || event.key === "Escape") {
          handled = true;
          if (isDrawing) finishPath();
          else if (event.key === "Escape") store().setPenTool(null);
          else {
            // Enter with nothing being drawn edits the selected path, as it does with the pen down.
            const { selectedEntityIds } = store();
            if (selectedEntityIds.length === 1) editPath(selectedEntityIds[0]);
          }
        } else if ((event.key === "Backspace" || event.key === "Delete") && isDrawing) {
          handled = true;
          removeLastPoint();
        }
      } else {
        handled = true;
        const key = event.key.toLowerCase();
        if (key === "enter" || key === "escape") store().setPenTool(null);
        else if (key === "backspace" || key === "delete") deleteSelectedPoint();
        // The gizmo only moves a point, and the path isn't deleted while editing its points.
        else handled = key === "w" || key === "e" || key === "r";
      }

      if (handled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") isSpacePressed = false;
      if (event.key === "Alt") isAltPressed = false;
    };
    const onBlur = () => {
      isSpacePressed = false;
      isAltPressed = false;
    };

    // The cursor's dot hides while the camera moves (Alt-drag, Space-drag, the middle button, wheel).
    const orbitControls = orbitControlsRef.current;
    const onOrbitStart = () => {
      isOrbiting = true;
    };
    const onOrbitEnd = () => {
      isOrbiting = false;
    };
    orbitControls?.addEventListener("start", onOrbitStart);
    orbitControls?.addEventListener("end", onOrbitEnd);

    // -- Store --------------------------------------------------------------------------------

    // Undo, redo or a delete can take the path away, or the picked point; a new selection ends
    // drawing or editing the path.
    const unsubscribeEntities = useEditorStore.subscribe(
      (state) => state.entities,
      () => {
        const pen = store().penTool;
        if (!pen?.pathId) return;
        const editable = pen.mode === "draw" ? (findDrawn(pen.pathId) && findEditable(pen.pathId)) : findEditable(pen.pathId);
        if (!editable) {
          if (pen.mode === "draw") finishPath();
          else store().setPenTool(null);
          return;
        }
        const contour = editable.contours[pen.contour ?? 0];
        if (!contour) store().setPenTool({ ...pen, contour: 0, selectedPoints: [] });
        else {
          const kept = pen.selectedPoints.filter((index) => index < contour.points.length);
          if (kept.length !== pen.selectedPoints.length) store().setPenTool({ ...pen, selectedPoints: kept });
        }
      },
    );
    const unsubscribeSelection = useEditorStore.subscribe(
      (state) => state.selectedEntityIds,
      (selectedIds) => {
        const pen = store().penTool;
        if (!pen?.pathId || (selectedIds.length === 1 && selectedIds[0] === pen.pathId)) return;
        if (pen.mode === "draw") finishPath();
        else store().setPenTool(null);
      },
    );
    const unsubscribePen = useEditorStore.subscribe(
      (state) => state.penTool,
      (pen, previous) => {
        // Backspace back to the lone first point removes the shape straight after, so it's gone by then.
        // A finished path stays open (closeDrawn only moves its origin).
        const finished = previous?.mode === "draw" && previous.pathId !== pen?.pathId ? previous.pathId : null;
        if (finished) queueMicrotask(() => closeDrawn(finished));
        if (pen?.mode !== "draw") {
          draft = null;
          plane = null;
        }
        container.style.cursor = pen?.mode === "draw" ? "crosshair" : "";
      },
    );

    // -- Each frame ---------------------------------------------------------------------------

    // A shape's other outlines while one is edited: their points and curves, one overlay each, so a
    // click on one of them edits that outline.
    const otherOverlays: PathEditOverlay[] = [];
    const showOtherContours = (contours: PathData[], matrix: THREE.Matrix4) => {
      while (otherOverlays.length < contours.length) {
        const added = new PathEditOverlay();
        scene.add(added.object);
        otherOverlays.push(added);
      }
      otherOverlays.forEach((each, i) =>
        each.show(
          contours[i] ? { path: contours[i], matrixWorld: matrix, selectedPoints: [], handles: [], preview: null, insertAt: null } : null,
          renderer.getPixelRatio(),
        ),
      );
    };

    // Editing: the path's points, the picked one's handles, where a click on the curve would add a
    // point, and the gizmo's stand-in on the picked point (left alone while the gizmo drags it).
    const showEditing = () => {
      const edited = editedPath();
      if (!edited) {
        overlay.show(null, 1);
        showOtherContours([], new THREE.Matrix4());
        return;
      }
      const { pen, editable, contour, path, matrix } = edited;
      const handles = visibleHandles(path, pen.selectedPoints);
      const others = editable.contours.filter((_, i) => i !== contour);
      showOtherContours(others, matrix);

      let insertAt: THREE.Vector3 | null = null;
      if (cursor && !gesture && !transformControlsRef.current?.axis) {
        const dots = [
          ...editable.contours.flatMap((each) => each.points.map((point) => pointWorld(point, matrix))),
          ...handles.map(({ index, side }) => handleTipWorld(path.points[index], side, matrix)),
        ];
        if (nearestScreenPoint(dots.map(toScreen), cursor, PICK_RADIUS) === null) {
          for (const each of [path, ...others]) {
            const onCurve = nearestOnCurve(each, (local) => toScreen(local.clone().applyMatrix4(matrix)), cursor, PICK_RADIUS);
            insertAt = onCurve?.point ?? null;
            if (insertAt) break;
          }
        }
      }

      const transformControls = transformControlsRef.current;
      // The gizmo sits on the last point picked.
      const primary = pen.selectedPoints[pen.selectedPoints.length - 1];
      const point = primary !== undefined ? path.points[primary] : undefined;
      if (point && !(transformControls?.dragging && transformControls.object === anchorProxy)) {
        anchorProxy.position.copy(pointWorld(point, matrix));
        anchorProxy.quaternion.copy(rotationOf(matrix));
        anchorProxy.updateMatrixWorld();
      }

      overlay.show({ path, matrixWorld: matrix, selectedPoints: pen.selectedPoints, handles, preview: null, insertAt }, renderer.getPixelRatio());
    };

    // Where the pen's next click puts a point, for the dot under the cursor: on the drawing plane, or
    // on the point a click there closes or finishes the path at. Null when a press wouldn't draw: off
    // the canvas, while the camera moves, with Alt or Space held (orbit, pan), or while a point's
    // handles are being dragged out.
    const cursorTarget = (drawn: ReturnType<typeof drawnPath>, drawPlane: THREE.Plane | null) => {
      if (!cursor || gesture || isOrbiting || isAltPressed || isSpacePressed || !drawPlane) return null;
      const end = drawn && endAt(drawn, cursor);
      if (drawn && end) return { position: pointWorld(drawn.path.points[end.index], drawn.matrix), end };
      const hit = projectOntoPlane(rayAt(cursor.x, cursor.y), drawPlane);
      return hit && { position: hit, end: null };
    };

    frameRef.current = () => {
      const pen = store().penTool;
      const pixelRatio = renderer.getPixelRatio();
      if (pen?.mode !== "draw") overlay.showCursor(null, false, pixelRatio);
      if (pen?.mode === "edit") {
        showEditing();
        return;
      }
      showOtherContours([], new THREE.Matrix4());
      if (!pen) {
        overlay.show(null, 1);
        return;
      }

      const drawn = drawnPath();
      // Before a path's first point, the plane follows the view.
      const drawPlane = drawn ? plane : drawingPlane(viewDirection(), orbitTarget());
      const target = cursorTarget(drawn, drawPlane);
      overlay.showCursor(target?.position ?? null, !!target?.end, pixelRatio);
      if (!drawn) {
        overlay.show(null, pixelRatio);
        return;
      }

      // The point being placed shows its handles; the cursor shows the next segment (none when a
      // click finishes the path).
      const { path, matrix } = drawn;
      const lastIndex = path.points.length - 1;
      const sides: HandleSide[] = path.points[lastIndex].mode === "smooth" && !path.closed ? ["in", "out"] : [];
      const handles = sides.map((side) => ({ index: lastIndex, side }));
      const hit = target && (!target.end || target.end.closes) ? target.position : null;

      overlay.show(
        {
          path,
          matrixWorld: matrix,
          selectedPoints: [],
          handles,
          preview: hit ? toLocal(hit, matrix) : null,
          insertAt: null,
        },
        pixelRatio,
      );
    };

    container.addEventListener("pointerdown", onPointerDown, true);
    container.addEventListener("dblclick", onDoubleClick, true);
    canvas.addEventListener("pointermove", onHover);
    canvas.addEventListener("pointerleave", onLeave);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    return () => {
      container.removeEventListener("pointerdown", onPointerDown, true);
      container.removeEventListener("dblclick", onDoubleClick, true);
      transformControls?.removeEventListener("objectChange", onGizmoChange);
      transformControls?.removeEventListener("dragging-changed", onGizmoDragging);
      orbitControls?.removeEventListener("start", onOrbitStart);
      orbitControls?.removeEventListener("end", onOrbitEnd);
      canvas.removeEventListener("pointermove", onHover);
      canvas.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("pointermove", onGestureMove);
      window.removeEventListener("pointerup", onGestureEnd);
      window.removeEventListener("pointercancel", onGestureEnd);
      if (moveFrame) window.cancelAnimationFrame(moveFrame);
      resumeHistory();
      unsubscribeEntities();
      unsubscribeSelection();
      unsubscribePen();
      frameRef.current = null;
      container.style.cursor = "";
      scene.remove(overlay.object, anchorProxy);
      overlay.dispose();
      otherOverlays.forEach((each) => {
        scene.remove(each.object);
        each.dispose();
      });
    };
    // Created once against the renderer, scene and controls (useViewportControls makes those first);
    // the camera is read through its ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rendererRef, scene, objectManager]);

  return anchorProxyRef;
}
