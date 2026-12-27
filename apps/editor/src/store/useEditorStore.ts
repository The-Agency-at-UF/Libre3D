/**
 * PURPOSE: The central Zustand store for the Libre3D editor. Holds the scene graph (entities),
 * selection state, animation states and events, camera profiles, and editor preferences.
 * Provides undo/redo history via zundo temporal middleware and persistence for local settings.
 */

import { ClampToEdgeWrapping, Euler, Vector3 } from "three";
import { create, type StateCreator, type StoreMutatorIdentifier } from "zustand";
import { persist, createJSONStorage, subscribeWithSelector } from "zustand/middleware";
import { temporal } from "zundo";
import { shallow } from "zustand/shallow";
import { getDescendantIds, getChildren, getEntityIndex, filterMoveRoots, canReparentEntities } from "../scene/entityIndex";
import { colorLayerOf, withTopColor } from "../scene/layers";
import type { SceneContent, StoredSceneContent } from "../utils/sceneDocument";
import {
  getEntityWorldMatrix,
  solveLocalFromWorld,
  makeTranslationMatrix,
  getWorldPosition,
  type EntityTRS,
} from "../utils/entityTransforms";
import {
  cloneAnimation,
  cloneStateValues,
  createEmptyAnimation,
  createObjectState,
  duplicateStates,
  getViewedState,
  removeStatesOf,
  resolveState,
  withoutLook,
  withoutStateLooks,
  type ObjectState,
  type SceneAnimation,
  type StateValueKey,
  type Look,
  type StateValues,
} from "../animation/objectStates";
import { reparentStates, type ParentChange } from "../animation/reparentStates";
import {
  createEvent,
  duplicateEvents,
  removeEventsOf,
  type EventTrigger,
  type SceneEvent,
} from "../animation/events";
import { cloneAction, type SceneAction } from "../animation/actions";
import { clonePath, DEFAULT_STROKE, pathsCenter, type PathData, type PathStroke } from "../paths/pathGeometry";
import { shiftPoints } from "../paths/pathEditing";
import { MIN_IMPORT_RADIUS, type ImportedSvgItem } from "../paths/svgImport";
import { cloneShape, flattenShape, shapeContours, type ShapeData, type ShapeSolid } from "../paths/shapeGeometry";
import { shapeCenterLines, type CenterLines } from "../paths/centerLine";

import { deepMerge } from "../scene/deepMerge";
import { sceneCameraEntity } from "../scene/activeCamera";
import { DEFAULT_CAMERA_PROFILE, DEFAULT_CAMERA_PROFILE_ID, DEFAULT_SCENE_CAMERA, initialFrameDefaults, initialPostProcessingDefaults, initialSceneDefaults } from "../scene/defaults";
import {
  cloneCameraProfile,
  cloneEntity,
  cloneMaterialLayer,
  createCameraProfile,
  createEntity,
  createEntityId,
  createFlatMaterialLayers,
  createImageLayer,
  createLightingLayer,
  createPaintLayer,
  createSceneCamera,
  createStartingEntities,
  ENTITY_DEFAULTS,
  initialEntities,
  switchLayerType,
  type PaintLayerType,
} from "../scene/entityFactories";
import { canRemoveLayer, canSwitchLayerType, isColorLayerType, moveLayer, newLayerIndex } from "../scene/layerStack";
import { assetOf, assetOpacity, canUseMaterialAsset, copyLayers, createMaterialAssetLayers, layersOf, nextMaterialAssetName, opacityOf, resolveEntities } from "../scene/materialAssets";

import type {
  CameraProfile,
  DeepPartial,
  Entity,
  EntityType,
  FrameSettingsConfig,
  ImageLayer,
  ImportNodeSpec,
  MaterialAsset,
  MaterialLayer,
  MaterialLayerType,
  PostProcessingConfig,
  SceneCameraSettings,
  SceneSettingsConfig,
} from "../scene/types";
import { cloneVector } from "../scene/vec3";

// A scene's own types live in scene/types.ts, so the share-link viewer can use them without this
// store. Re-exported for the editor's components, which import them from here.
export type {
  CameraProfile,
  ColorLayer,
  DeepPartial,
  DepthLayer,
  DisplaceLayer,
  DisplaceType,
  Entity,
  FresnelLayer,
  GlassLayer,
  GradientLayer,
  LightingMapSlot,
  NoiseLayer,
  MatcapLayer,
  NoiseType,
  NormalLayer,
  PaintColor,
  RainbowLayer,
  RampStop,
  TextureRef,
  VoronoiStyle,
  EntityType,
  FrameMode,
  FrameSettingsConfig,
  FrameSizePreset,
  ImageLayer,
  ImageProjection,
  ImportNodeSpec,
  LightingLayer,
  LightingModel,
  BlendMode,
  MaterialAsset,
  MaterialLayer,
  MaterialLayerType,
  PlayCameraMode,
  PlayCameraSettings,
  PostProcessingConfig,
  SceneSettingsConfig,
} from "../scene/types";

/**
 * Why the open scene can't be edited here. `openElsewhere`: another tab or device holds its editing
 * lock (useSceneLock.ts). A viewer of a shared scene would be another reason, later.
 */
export type ReadOnlyReason = "openElsewhere";

/**
 * The pen tool (viewport/hooks/useViewportPenTool.ts): drawing new shapes or paths ("draw") or editing
 * one path's or shape's points ("edit"). While drawing, `draws` is what it draws: a filled shape (the
 * default) or a tube path. `pathId` is the shape or path being drawn (null while the pen is on
 * between them) or the path or shape edited; `selectedPoints` are the edited path's picked points, indices
 * into its points, in the order they were picked (the last one is the one the gizmo and the Point row
 * show). A shape has several closed outlines (paths/shapeGeometry.ts's shapeContours): `contour` is the
 * one being edited, which `selectedPoints` are in (0 when missing).
 */
export interface PenToolState {
  mode: "draw" | "edit";
  pathId: string | null;
  selectedPoints: number[];
  contour?: number;
  draws?: "shape" | "path";
}

type EntityTransformUpdates = Partial<Pick<Entity, "position" | "rotation" | "scale" | "color">> & {
};

export interface EditorState {
  entities: Entity[];
  selectedEntityIds: string[];
  activeProfileId: string;
  cameraProfiles: Record<string, CameraProfile>;
  setActiveProfile: (id: string) => void;
  addCameraProfile: (id: string, data?: Partial<CameraProfile>) => string;
  deleteCameraProfile: (id: string) => void;
  updateProfileData: (id: string, updates: Partial<CameraProfile>) => void;
  addEntity: (type: EntityType) => string;
  addImportedModelHierarchy: (assetId: string, nodes: ImportNodeSpec[]) => string;
  duplicateEntity: (ids: string[]) => void;
  removeEntity: (ids: string[]) => void;
  reparentEntities: (ids: string[], newParentId: string | null, index?: number) => void;
  groupEntities: (ids: string[]) => string;
  ungroupEntity: (id: string) => void;
  updateEntityTransform: (id: string, updates: EntityTransformUpdates) => void;
  updateMultipleEntityTransforms: (updates: Record<string, EntityTransformUpdates>) => void;
  selectEntity: (id: string | null, multi?: boolean) => void;
  selectEntities: (ids: string[], mode?: "replace" | "add" | "subtract") => void;
  toggleVisibility: (id: string) => void;
  toggleLock: (id: string) => void;
  renameEntity: (id: string, newName: string) => void;
  renameEntities: (updates: Record<string, string>) => void;
  /**
   * The radius or cap style of every path among `ids`, in one undo step (not their trim, which
   * states can set: see updateShownTransforms).
   */
  updatePathStrokes: (ids: string[], updates: Partial<PathStroke>) => void;
  /**
   * A shape the pen tool drew: one outline (`outline`, in the shape's own XY plane, so turned by
   * `rotation`), its origin at `origin`. Filled in the default shape colour from both sides, like an
   * imported one. Selected, like addEntity. Returns its ID.
   */
  addShape: (origin: [number, number, number], rotation: [number, number, number], outline: PathData) => string;
  /**
   * A path the pen tool drew (the Path pen), its origin at `origin` and its points relative to it.
   * Selected, like addEntity. Returns its ID.
   */
  addPath: (origin: [number, number, number], path: PathData) => string;
  /**
   * Replaces a path's points (the pen tool's edits; see paths/pathEditing.ts). The points belong to
   * the path, not to a state, so this changes them in every state.
   */
  updatePath: (id: string, path: PathData) => void;
  /** Replaces a shape's outlines (the pen tool's edits). Flat: their points' and handles' Z is dropped. */
  updateShape: (id: string, shape: ShapeData) => void;
  /**
   * Moves a path's or shape's origin to the middle of its curves (pathsCenter) without moving it on
   * screen: its points shift one way and its position the other. Its states keep their transforms,
   * so it's for one that has none yet: the pen tool's, as it finishes drawing one.
   */
  centerOrigin: (id: string) => void;
  /**
   * The shapes and paths of an imported SVG (paths/svgImport.ts), in one undo step: one named `name`,
   * or several ("Shape 1", "Path 1", …) in a group named `name`. Selects it and puts the pen down.
   * Returns its ID ("" when there's nothing to add).
   */
  addImportedSvg: (name: string, items: ImportedSvgItem[]) => string;
  /**
   * An imported picture (utils/importImage.ts) as a plane named `name`, at the origin: `aspect` is its
   * width / height, and `textureAssetId` its bytes in the texture store, shown unlit from both sides
   * and blended when it has see-through pixels (`transparent`). Selects it and puts the pen down.
   * Returns its ID.
   */
  addImagePlane: (name: string, textureAssetId: string, aspect: number, transparent: boolean) => string;
  /** The extrusion (depth) or bevel of every shape among `ids`, in one undo step. */
  updateShapeSolids: (ids: string[], updates: Partial<ShapeSolid>) => void;
  /**
   * Sets lens fields (projection, field of view, size, near, far) on every camera among `ids`, in one
   * undo step, so a multi-selection is edited at once. Field of view goes to the state a camera is
   * shown in (Base: the camera's own), as transform edits do. A size or distance that isn't a
   * positive number is ignored whole. Other entities among `ids` are left alone.
   */
  updateSceneCameras: (ids: string[], updates: Partial<SceneCameraSettings>) => void;
  /**
   * Convert to Path: every shape among `ids` and inside them (an import selects its group) becomes
   * a path along the middle of its strokes (paths/centerLine.ts), with a tube as thick as the
   * strokes, in one undo step. A shape keeps its ID, name, place, material, states and events; when
   * it has several strokes, the others become paths next to it ("Shape 1 (2)"). Returns how many
   * shapes were converted.
   */
  convertShapesToPaths: (ids: string[]) => number;

  // Viewport / Projection
  activeTransformTool: "translate" | "rotate" | "scale";
  /**
   * Drawing or editing paths (see PenToolState), or null. Not saved and not undoable; off in Play,
   * during a ▶ preview, and while view only.
   */
  penTool: PenToolState | null;
  setPenTool: (penTool: PenToolState | null) => void;
  /**
   * Editing an object's Depth layer in the viewport (useViewportDepthGizmo): its handles show, and
   * the transform gizmo moves the layer's origin instead of the object. The object's ID, or null.
   * Not saved and not undoable; off like the pen, and the pen and it end each other.
   */
  depthEdit: string | null;
  setDepthEdit: (entityId: string | null) => void;
  projectionMode: "perspective" | "orthographic";
  transformSpace: "world" | "local";

  sceneSettings: SceneSettingsConfig;
  postProcessing: PostProcessingConfig;

  // Frame
  hudOverlay: string;
  viewportZoom: number;
  frame: FrameSettingsConfig;

  // Play Mode / Preview
  isPreviewMode: boolean;
  setPreviewMode: (active: boolean) => void;
  /**
   * The transition the Edit Event panel's ▶ is playing in the editor viewport (useViewportPlay), by
   * action ID, or null. Not saved and not undoable, and allowed in a view-only scene: it's looking.
   */
  previewingActionId: string | null;
  setPreviewingAction: (actionId: string | null) => void;

  /**
   * Number of .glb imports currently being read/parsed (file picked but
   * entities not yet materialized). Not persisted — like isPreviewMode it's
   * transient session state that happens to need cross-component visibility.
   */
  pendingImportCount: number;
  adjustPendingImports: (delta: number) => void;

  /**
   * Why the scene can't be edited right now; null when it can. While set, updates that would change
   * the scene's content are dropped (see guardSceneContent). Not persisted and not undoable: the
   * editor sets it each time it opens a scene and whenever the editing lock moves.
   */
  readOnlyReason: ReadOnlyReason | null;
  setReadOnly: (reason: ReadOnlyReason | null) => void;

  /**
   * Object states and events (see animation/objectStates.ts and animation/events.ts). Saved with the
   * scene and undoable.
   */
  animation: SceneAnimation;
  /**
   * The state each object is shown in while editing (entity ID → state ID; no entry = Base). It
   * stays when the object is deselected, and is saved with the scene so it reopens as it was left.
   * Not undoable, and allowed while read-only (looking at a state changes nothing). Read it through
   * selectViewedObjectState, which treats an entry whose state is gone (deleted, undone) as Base.
   */
  viewedStates: Record<string, string>;
  /** Shows an object in one of its states, or in Base (null). */
  setViewedState: (entityId: string, stateId: string | null) => void;
  /** Adds "State N" (setting nothing yet) to an object and views it, like addEntity selects. Returns its ID. */
  addState: (entityId: string) => string;
  renameState: (stateId: string, name: string) => void;
  removeState: (stateId: string) => void;
  /** Sets values in a state, leaving the ones not passed as they are. */
  setStateValues: (stateId: string, values: StateValues) => void;
  /**
   * Transform edits from the inspector and the gizmo: each object's go to the state it's shown in,
   * or to its own values in Base. One undo step for all of them.
   */
  updateShownTransforms: (updates: Record<string, StateValues>) => void;
  /**
   * Colour and opacity edits from the Materials panel (entity ID → what changed): each object's go
   * to the state it's shown in, or in Base to its own opacity and its top Color layer. An object
   * that uses a material asset is the asset's colour and opacity in every state, so both always go
   * to the asset (its top Color layer, its opacity) and every object using it changes. One undo
   * step for all of them. A colour is dropped for an object with no Color layer.
   */
  updateShownLooks: (updates: Record<string, Look>) => void;
  /** "Reset to Base": the state stops setting that value, so it follows the object's own again. */
  clearStateValue: (stateId: string, key: StateValueKey) => void;
  /** Adds an event to an object, last in its list, with one transition of the object. Returns its ID. */
  addEvent: (ownerId: string, trigger: EventTrigger) => string;
  /** Changes an event's trigger or replaces its actions (a list edited as a whole). */
  /** Changes an event's trigger, its key (Key Down, Key Up: a `KeyboardEvent.code`), or its actions. One undo step. */
  updateEvent: (eventId: string, updates: { trigger?: EventTrigger; key?: string; actions?: SceneAction[] }) => void;
  removeEvent: (eventId: string) => void;

  updatePostProcessing: (updates: DeepPartial<PostProcessingConfig>) => void;
  updateSceneSettings: (updates: DeepPartial<SceneSettingsConfig>) => void;
  updateFrameSettings: (updates: DeepPartial<FrameSettingsConfig>) => void;
  /**
   * Reusable materials by ID, saved with the scene (`scene.materials`). Empty until material assets
   * arrive (task D, PR 6). Undoable.
   */
  materials: Record<string, MaterialAsset>;
  /**
   * Makes a material asset and returns its ID: a new one (Lighting over a white Color layer), or,
   * given an object, one with a copy of that object's layers and its opacity, which the object then uses.
   */
  createMaterialAsset: (fromEntityId?: string) => string;
  /**
   * Adds a copy of a material from outside the scene (the Libre3D library) as an asset of this
   * scene, its layers under new IDs, and returns its ID ("" when the store refused it).
   */
  addMaterialAsset: (source: Pick<MaterialAsset, "name" | "layers" | "opacity">) => string;
  renameMaterialAsset: (assetId: string, name: string) => void;
  /** Sets how see-through every object using an asset is (0-1, clamped; 1 is stored as none). */
  setMaterialAssetOpacity: (assetId: string, opacity: number) => void;
  /** Deletes an asset. The objects using it keep its look as layers of their own, in the same undo step. */
  removeMaterialAsset: (assetId: string) => void;
  /**
   * Makes objects use an asset in place of their own layers, which are discarded (scene/materialAssets.ts).
   * Groups, lights and imported models' meshes are left as they are.
   */
  applyMaterialAsset: (assetId: string, entityIds: string[]) => void;
  /** Gives objects their asset's layers as their own (new layer IDs) and unlinks them from it. */
  detachMaterialAsset: (entityIds: string[]) => void;
  /**
   * The layer actions below take the ID of whose stack they edit: an object's, or a material
   * asset's. An object that uses an asset has its asset's stack edited, so every object using it
   * changes.
   *
   * Adds a layer to a stack (scene/layerStack.ts): a colour layer just under Lighting (a
   * Fresnel layer over it, where it glows), or a Lighting layer on top when it has none. `depthFar`:
   * where a new Depth layer's ramp ends (its object's reach); 2 when not given.
   */
  addMaterialLayer: (ownerId: string, layerType: MaterialLayerType, depthFar?: number) => void;
  /** Removes a layer the stack rules allow removing (never Lighting; a painting layer only while another one stays). */
  removeMaterialLayer: (ownerId: string, layerId: string) => void;
  /** Turns a colour layer into another colour type, keeping its ID, eye, opacity, blend mode and Mode. */
  switchMaterialLayerType: (ownerId: string, layerId: string, type: PaintLayerType, depthFar?: number) => void;
  /** Moves a layer to `toIndex` in the stack (top = 0), above the Image layers. */
  moveMaterialLayer: (ownerId: string, layerId: string, toIndex: number) => void;
  updateMaterialLayer: (ownerId: string, layerId: string, updates: Partial<MaterialLayer>) => void;
  /** One layer of each stack (owner ID → layer and changes), one undo step for all of them. */
  updateMultipleEntityMaterialLayers: (updates: Record<string, { layerId: string; updates: Partial<MaterialLayer> }>) => void;
  /** Sets how see-through objects are (entity ID → 0-1), one undo step for all of them. */
  setEntityOpacity: (opacities: Record<string, number>) => void;
  /**
   * Replaces an object's whole layer stack, and its opacity when given. Used for the layers derived
   * from an imported mesh's own material (viewport/importedModels.ts).
   */
  setEntityMaterialLayers: (entityId: string, layers: MaterialLayer[], opacity?: number) => void;
  /**
   * Replaces the whole scene with a saved one (null = a new scene's starting content) and clears
   * undo history, so Ctrl+Z can't reach into the previously open scene.
   */
  loadScene: (content: StoredSceneContent | null) => void;
  setEditorState:(updates: Partial<Omit<EditorState, "entities" | "animation" | "selectedEntityIds" | "addEntity" | "addImportedModelHierarchy" | "removeEntity" | "updateEntityTransform" | "updateMultipleEntityTransforms" | "selectEntity" | "selectEntities" | "toggleVisibility" | "toggleLock" | "renameEntity" | "updatePostProcessing" | "updateSceneSettings" | "setEditorState" | "setActiveProfile" | "addCameraProfile" | "updateProfileData" | "setPreviewMode" | "setPreviewingAction" | "addMaterialLayer" | "removeMaterialLayer" | "updateMaterialLayer" | "updateMultipleEntityMaterialLayers" | "setEntityMaterialLayers">>) => void;
}

// The layers of `entity` changed by `change`, for actions that edit one object's stack; the same
// entity when it has none or nothing changed.
const withLayers = (entity: Entity, change: (layers: MaterialLayer[]) => MaterialLayer[]): Entity => {
  if (!entity.materialLayers) return entity;
  const layers = change(entity.materialLayers);
  return layers === entity.materialLayers ? entity : { ...entity, materialLayers: layers };
};

type LayerChange = (layers: MaterialLayer[]) => MaterialLayer[];

// The update that applies each change to its owner's stack (owner ID → change), or no update at
// all when nothing changed, so an action the stack rules refuse records no undo step. An owner is a
// material asset, an object that uses one (its asset's stack is changed, once, however many of its
// users are named), or an object with layers of its own.
const changeStacks = (state: EditorState, changes: Record<string, LayerChange>): Partial<EditorState> | EditorState => {
  const { byId } = getEntityIndex(state.entities);
  const ownChanges = new Map<string, LayerChange>();
  let materials = state.materials;
  const changedAssets = new Set<string>();

  for (const [ownerId, change] of Object.entries(changes)) {
    const entity = byId.get(ownerId);
    const asset = state.materials[ownerId] ?? (entity && assetOf(entity, state.materials));
    if (!asset) {
      ownChanges.set(ownerId, change);
    } else if (!changedAssets.has(asset.id)) {
      changedAssets.add(asset.id);
      const layers = change(asset.layers);
      if (layers !== asset.layers) materials = { ...materials, [asset.id]: { ...asset, layers } };
    }
  }

  const entities =
    ownChanges.size > 0 ? state.entities.map((entity) => (ownChanges.has(entity.id) ? withLayers(entity, ownChanges.get(entity.id)!) : entity)) : state.entities;
  const entitiesChanged = entities.some((entity, index) => entity !== state.entities[index]);
  if (!entitiesChanged && materials === state.materials) return state;
  return { ...(entitiesChanged ? { entities } : null), ...(materials !== state.materials ? { materials } : null) };
};

const changeLayers = (state: EditorState, ownerId: string, change: LayerChange) => changeStacks(state, { [ownerId]: change });

// The entities with these opacities (entity ID → 0-1; 1 is stored as none), for the ones that have
// a material of their own (an object on a material asset has the asset's opacity); the same list
// when nothing changed.
const withOpacities = (entities: Entity[], opacities: Record<string, number>): Entity[] => {
  const next = entities.map((entity) => {
    const opacity = opacities[entity.id];
    if (opacity === undefined || !entity.materialLayers || entity.materialAssetId) return entity;
    const clamped = Math.min(1, Math.max(0, opacity));
    if ((entity.opacity ?? 1) === clamped) return entity;
    const { opacity: _old, ...rest } = entity;
    return clamped === 1 ? rest : { ...rest, opacity: clamped };
  });
  return next.some((entity, index) => entity !== entities[index]) ? next : entities;
};

// The assets with these opacities (asset ID → 0-1; 1 is stored as none); the same record when
// nothing changed.
const withAssetOpacities = (materials: Record<string, MaterialAsset>, opacities: Record<string, number>): Record<string, MaterialAsset> => {
  let next = materials;
  for (const [assetId, opacity] of Object.entries(opacities)) {
    const asset = next[assetId];
    const clamped = Math.min(1, Math.max(0, opacity));
    if (!asset || assetOpacity(asset) === clamped) continue;
    const { opacity: _old, ...rest } = asset;
    next = { ...next, [assetId]: clamped === 1 ? rest : { ...rest, opacity: clamped } };
  }
  return next;
};

// A stack with one layer's values changed; the same stack when it doesn't hold the layer.
const withLayerUpdates =
  (layerId: string, updates: Partial<MaterialLayer>): LayerChange =>
  (layers) =>
    layers.some((layer) => layer.id === layerId) ? layers.map((layer) => (layer.id === layerId ? ({ ...layer, ...updates } as MaterialLayer) : layer)) : layers;

// `entity` with a copy of its asset's layers and the asset's opacity as its own, no longer using the asset.
const detached = (entity: Entity, materials: Record<string, MaterialAsset>): Entity => {
  if (!entity.materialAssetId) return entity;
  const { materialAssetId: _assetId, ...rest } = entity;
  const asset = assetOf(entity, materials);
  if (!asset || !entity.materialLayers) return rest;
  const { opacity: _own, ...kept } = rest;
  const opacity = assetOpacity(asset);
  return { ...kept, materialLayers: copyLayers(asset.layers), ...(opacity < 1 ? { opacity } : null) };
};

// `entity` using the asset `assetId`: its own layers and opacity are discarded, as it's drawn with
// the asset's (scene/materialAssets.ts).
const attached = (entity: Entity, assetId: string): Entity => {
  const { opacity: _own, ...rest } = entity;
  return { ...rest, materialAssetId: assetId, materialLayers: [] };
};

/**
 * The entities as the viewport draws them: each object that uses a material asset with the asset's
 * layers (scene/materialAssets.ts). The same list while the entities and assets are the same.
 */
export const selectDrawnEntities = (state: Pick<EditorState, "entities" | "materials">): Entity[] => resolveEntities(state.entities, state.materials);

/** The parts of the state that are saved as the scene (see utils/sceneDocument.ts). */
export const selectSceneContent = (state: EditorState): SceneContent => ({
  entities: state.entities,
  sceneSettings: state.sceneSettings,
  postProcessing: state.postProcessing,
  frame: state.frame,
  cameraProfiles: state.cameraProfiles,
  activeProfileId: state.activeProfileId,
  animation: state.animation,
  viewedStates: state.viewedStates,
  materials: state.materials,
});

/** The state an object is shown in, or null when it's shown in Base (see `viewedStates`). */
export const selectViewedObjectState = (state: EditorState, entityId: string): ObjectState | null =>
  getViewedState(state.viewedStates, state.animation.states, entityId);

// The `animation` part of an update that replaces its states, its events, or both, or nothing when
// neither changed.
const withAnimation = (animation: SceneAnimation, changes: Partial<SceneAnimation>) => {
  const { states = animation.states, events = animation.events } = changes;
  return states === animation.states && events === animation.events ? null : { animation: { ...animation, states, events } };
};

// The update that replaces one event through `update`, or no change when it's gone.
const updatingEvent = (
  state: EditorState,
  eventId: string,
  update: (event: SceneEvent) => SceneEvent,
): Partial<EditorState> => {
  const event = state.animation.events[eventId];
  return event ? withAnimation(state.animation, { events: { ...state.animation.events, [eventId]: update(event) } })! : {};
};

// The update that replaces one state through `update`, or no change when it's gone.
const updatingState = (
  state: EditorState,
  stateId: string,
  update: (objectState: ObjectState) => ObjectState,
): Partial<EditorState> => {
  const objectState = state.animation.states[stateId];
  return objectState ? withAnimation(state.animation, { states: { ...state.animation.states, [stateId]: update(objectState) } })! : {};
};

// Where an object's parent is in the world, from the stored tree (null = the scene).
const getParentWorld = (entities: Entity[], parentId: string | null | undefined) =>
  parentId ? getEntityWorldMatrix(entities, parentId) : null;

// What read-only mode protects: the scene's content, less its cameras. Moving the view (and picking
// a camera) is how you look at a scene you can't edit, and nothing is saved while read-only; the
// scene is reloaded from the cloud before editing resumes.
const PROTECTED_SCENE_KEYS = ["entities", "sceneSettings", "postProcessing", "frame", "animation", "materials"] as const;

// What persist saves in this browser (partialize): editor preferences only. The scene is saved per
// scene in the cloud.
const PERSISTED_PREFERENCES = [
  "activeTransformTool",
  "projectionMode",
  "transformSpace",
  "hudOverlay",
  "viewportZoom",
] as const satisfies readonly (keyof EditorState)[];

/**
 * Middleware between persist and the store's actions: while `readOnlyReason` is set, an update that
 * would change the scene's content is dropped whole (nothing half-applied, nothing recorded for
 * undo). This is the backstop behind the UI's disabled controls, since every action, hotkey, and
 * viewport gesture writes through the `set` it hands the actions. `loadScene` and `setReadOnly`
 * write with `api.setState`, which it doesn't touch. Undo also bypasses it (zundo writes from
 * outside), which is why entering read-only clears the history.
 */
const guardSceneContent =
  <T extends EditorState, Mps extends [StoreMutatorIdentifier, unknown][] = [], Mcs extends [StoreMutatorIdentifier, unknown][] = []>(
    creator: StateCreator<T, Mps, Mcs>,
  ): StateCreator<T, Mps, Mcs> =>
  (set, get, api) => {
    const guardedSet = ((partial: unknown, replace?: boolean) => {
      // get() is still undefined while create() builds the initial state.
      const state = get() as T | undefined;

      if (!state?.readOnlyReason) {
        return (set as (partial: unknown, replace?: boolean) => void)(partial, replace);
      }

      const next = (typeof partial === "function" ? partial(state) : partial) as Partial<EditorState> | null;

      if (next && PROTECTED_SCENE_KEYS.some((key) => key in next && next[key] !== state[key])) {
        return;
      }

      return (set as (partial: unknown, replace?: boolean) => void)(next, replace);
    }) as typeof set;

    return creator(guardedSet, get, api);
  };

export const useEditorStore = create<EditorState>()(
  subscribeWithSelector(
    temporal(
      persist(
        guardSceneContent((set, get, api) => ({
          entities: initialEntities.map(cloneEntity),
          selectedEntityIds: [],
          activeProfileId: DEFAULT_CAMERA_PROFILE_ID,
          cameraProfiles: {
            [DEFAULT_CAMERA_PROFILE_ID]: cloneCameraProfile(DEFAULT_CAMERA_PROFILE),
          },
          setActiveProfile: (id) => set({ activeProfileId: id }),
          addCameraProfile: (id, data = {}) => {
            set((state) => {
              const nextProfile = createCameraProfile(id, data);
              return {
                cameraProfiles: {
                  ...state.cameraProfiles,
                  [id]: nextProfile,
                },
                activeProfileId: id,
              };
            });

            return id;
          },
          deleteCameraProfile: (id) =>
            set((state) => {
              if (id === DEFAULT_CAMERA_PROFILE_ID || !state.cameraProfiles[id]) {
                return state;
              }

              const nextCameraProfiles = { ...state.cameraProfiles };
              delete nextCameraProfiles[id];

              return {
                cameraProfiles: nextCameraProfiles,
                activeProfileId: state.activeProfileId === id ? DEFAULT_CAMERA_PROFILE_ID : state.activeProfileId,
              };
            }),
          updateProfileData: (id, updates) =>
            set((state) => {
              const existingProfile = state.cameraProfiles[id] ?? createCameraProfile(id);
              const nextProfile: CameraProfile = {
                ...existingProfile,
                ...updates,
                position: updates.position ? cloneVector(updates.position) : cloneVector(existingProfile.position),
                target: updates.target ? cloneVector(updates.target) : cloneVector(existingProfile.target),
                ...(updates.play ? { play: { ...updates.play } } : null),
              };

              return {
                cameraProfiles: {
                  ...state.cameraProfiles,
                  [id]: nextProfile,
                },
              };
            }),
          addEntity: (type) => {
            let newId = "";
            set((state) => {
              // A camera captures the current view (entityFactories.createSceneCamera).
              const entity =
                type === "camera"
                  ? createSceneCamera(state.cameraProfiles[state.activeProfileId] ?? state.cameraProfiles[DEFAULT_CAMERA_PROFILE_ID] ?? DEFAULT_CAMERA_PROFILE, state.projectionMode)
                  : createEntity(type);
              newId = entity.id;

              return {
                entities: [...state.entities, entity],
                selectedEntityIds: [entity.id],
              };
            });
            return newId;
          },
          addImportedModelHierarchy: (assetId, nodes) => {
            let rootRealId = "";
            set((state) => {
              const rootNode = nodes.find((node) => node.parentTempId === null);
              if (!rootNode) return state;

              const tempToReal = new Map<string, string>();
              nodes.forEach((node) => tempToReal.set(node.tempId, createEntityId()));
              rootRealId = tempToReal.get(rootNode.tempId)!;

              const newEntities: Entity[] = nodes.map((node) => {
                const isRoot = node.tempId === rootNode.tempId;
                return {
                  id: tempToReal.get(node.tempId)!,
                  type: "importedModel",
                  name: node.name,
                  position: cloneVector(node.position),
                  rotation: cloneVector(node.rotation),
                  scale: cloneVector(node.scale),
                  parentId: node.parentTempId ? tempToReal.get(node.parentTempId) ?? null : null,
                  nodePath: [...node.nodePath],
                  rootEntityId: rootRealId,
                  ...(isRoot ? { assetId, sourceFileName: node.name } : {}),
                  visible: true,
                  locked: false,
                };
              });

              return {
                entities: [...state.entities, ...newEntities],
                selectedEntityIds: [rootRealId],
              };
            });
            return rootRealId;
          },
          duplicateEntity: (ids) => {
            set((state) => {
              const { byId } = getEntityIndex(state.entities);
              const requestedRootIds = new Set(ids);
              const cloneOrder: string[] = [];
              const seen = new Set<string>();

              ids.forEach((id) => {
                if (!byId.has(id)) return;
                if (!seen.has(id)) {
                  seen.add(id);
                  cloneOrder.push(id);
                }
                getDescendantIds(state.entities, id).forEach((descId) => {
                  if (!seen.has(descId)) {
                    seen.add(descId);
                    cloneOrder.push(descId);
                  }
                });
              });

              if (cloneOrder.length === 0) return state;

              const idMap = new Map<string, string>();
              cloneOrder.forEach((id) => idMap.set(id, createEntityId()));

              // A requested copy is set a little apart from its original (its states too).
              const copyOffset: [number, number, number] = [0.5, 0, 0.5];
              const copyOffsets = new Map(
                cloneOrder.filter((id) => requestedRootIds.has(id)).map((id) => [id, copyOffset] as const),
              );

              const newEntities: Entity[] = cloneOrder.map((id) => {
                const original = byId.get(id)!;
                const isRequestedRoot = requestedRootIds.has(id);
                const newParentId = original.parentId ? idMap.get(original.parentId) ?? original.parentId : original.parentId;
                const newRootEntityId = original.rootEntityId ? idMap.get(original.rootEntityId) ?? original.rootEntityId : original.rootEntityId;

                return {
                  ...cloneEntity(original),
                  id: idMap.get(id)!,
                  name: isRequestedRoot ? `${original.name} (Copy)` : original.name,
                  parentId: newParentId,
                  rootEntityId: newRootEntityId,
                  position: isRequestedRoot
                    ? [
                      original.position[0] + copyOffset[0],
                      original.position[1] + copyOffset[1],
                      original.position[2] + copyOffset[2],
                    ] as [number, number, number]
                    : cloneVector(original.position),
                };
              });

              // Copies of the states and events too, and each copy shown in the copy of the state its
              // original shows.
              const { states, stateIdMap } = duplicateStates(state.animation.states, idMap, copyOffsets);
              const events = duplicateEvents(state.animation.events, idMap, stateIdMap);
              const copiedViews = cloneOrder
                .map((id) => [idMap.get(id)!, stateIdMap.get(selectViewedObjectState(state, id)?.id ?? "")] as const)
                .filter((view): view is readonly [string, string] => view[1] !== undefined);

              return {
                entities: [...state.entities, ...newEntities],
                selectedEntityIds: cloneOrder.filter((id) => requestedRootIds.has(id)).map((id) => idMap.get(id)!),
                ...withAnimation(state.animation, { states, events }),
                ...(copiedViews.length > 0 ? { viewedStates: { ...state.viewedStates, ...Object.fromEntries(copiedViews) } } : null),
              };
            });
          },
          removeEntity: (ids) => {
            const { entities } = get();
            const allIds = new Set(ids);
            ids.forEach((id) => {
              getDescendantIds(entities, id).forEach((descId) => allIds.add(descId));
            });

            // Note: this intentionally does NOT free the removed entities'
            // model/texture assets, so undo always gets a working entity back.
            // Local copies are a cache of the cloud ones (assetTransfers.ts);
            // nothing evicts them yet. The removed objects' states and events, and
            // other objects' actions that move them, go in the same set, so one undo
            // brings all of it back together.
            set((state) => ({
              entities: state.entities.filter((entity) => !allIds.has(entity.id)),
              selectedEntityIds: state.selectedEntityIds.filter((id) => !allIds.has(id)),
              ...withAnimation(state.animation, {
                states: removeStatesOf(state.animation.states, allIds),
                events: removeEventsOf(state.animation.events, allIds),
              }),
            }));
          },
          // World-space placement is preserved: the new local TRS is solved from
          // the stored parent chain so the object doesn't visually jump. One
          // set() call = one zundo undo step for the whole move. `index` counts
          // siblings under the new parent *after* the moved entities are removed
          // (standard drop-index semantics); omitted/out-of-range appends last.
          reparentEntities: (ids, newParentId, index) =>
            set((state) => {
              const moveRoots = filterMoveRoots(state.entities, ids);
              if (moveRoots.length === 0 || !canReparentEntities(state.entities, moveRoots, newParentId)) {
                return state;
              }

              const { byId } = getEntityIndex(state.entities);
              const parentWorld = newParentId ? getEntityWorldMatrix(state.entities, newParentId) : null;
              const solvedById = new Map<string, EntityTRS>();
              const parentChanges: ParentChange[] = [];
              for (const id of moveRoots) {
                const entity = byId.get(id)!;
                // Same-parent moves are pure sibling reorders — keep the stored
                // TRS bit-identical instead of a solve/decompose round-trip.
                if ((entity.parentId ?? null) === (newParentId ?? null)) continue;
                solvedById.set(id, solveLocalFromWorld(getEntityWorldMatrix(state.entities, id), parentWorld));
                parentChanges.push({ entity, from: getParentWorld(state.entities, entity.parentId), to: parentWorld });
              }

              const movingSet = new Set(moveRoots);
              const remaining = state.entities.filter((entity) => !movingSet.has(entity.id));
              const moved: Entity[] = moveRoots.map((id) => {
                const original = byId.get(id)!;
                const solved = solvedById.get(id);
                return {
                  ...original,
                  parentId: newParentId,
                  ...(solved
                    ? {
                      position: cloneVector(solved.position),
                      rotation: cloneVector(solved.rotation),
                      scale: cloneVector(solved.scale),
                    }
                    : null),
                };
              });

              // Sibling order is array position among same-parent entities:
              // insert before the array slot of the sibling currently at `index`.
              let insertAt = remaining.length;
              if (index !== undefined) {
                const siblingArrayIndexes = remaining
                  .map((entity, arrayIndex) => ({ entity, arrayIndex }))
                  .filter(({ entity }) => (entity.parentId ?? null) === (newParentId ?? null))
                  .map(({ arrayIndex }) => arrayIndex);
                if (index < siblingArrayIndexes.length) insertAt = siblingArrayIndexes[index];
              }

              return {
                entities: [...remaining.slice(0, insertAt), ...moved, ...remaining.slice(insertAt)],
                ...withAnimation(state.animation, { states: reparentStates(state.animation.states, parentChanges) }),
              };
            }),
          groupEntities: (ids) => {
            let groupId = "";
            set((state) => {
              const moveRoots = filterMoveRoots(state.entities, ids);
              if (moveRoots.length === 0) return state;

              const { byId } = getEntityIndex(state.entities);
              const parentIds = new Set(moveRoots.map((id) => byId.get(id)?.parentId ?? null));
              const groupParentId = parentIds.size === 1 ? [...parentIds][0] : null;
              // The members end up under the new group, whose own parent is
              // groupParentId — legality (cycles, imported-model boundary) is
              // identical to reparenting them straight onto groupParentId,
              // since the group itself is a plain node.
              if (!canReparentEntities(state.entities, moveRoots, groupParentId)) return state;

              const memberWorlds = new Map(
                moveRoots.map((id) => [id, getEntityWorldMatrix(state.entities, id)] as const),
              );
              const centroid: [number, number, number] = [0, 0, 0];
              memberWorlds.forEach((world) => {
                const [x, y, z] = getWorldPosition(world);
                centroid[0] += x / moveRoots.length;
                centroid[1] += y / moveRoots.length;
                centroid[2] += z / moveRoots.length;
              });

              // The group pivots at the members' world centroid, with identity
              // world rotation/scale (Blender's default for a new Empty parent).
              const groupWorld = makeTranslationMatrix(centroid);
              const groupParentWorld = groupParentId ? getEntityWorldMatrix(state.entities, groupParentId) : null;
              const groupLocal = solveLocalFromWorld(groupWorld, groupParentWorld);

              const group: Entity = {
                id: createEntityId(),
                type: "group",
                name: "Group",
                position: cloneVector(groupLocal.position),
                rotation: cloneVector(groupLocal.rotation),
                scale: cloneVector(groupLocal.scale),
                visible: true,
                locked: false,
                parentId: groupParentId,
              };
              groupId = group.id;

              const movingSet = new Set(moveRoots);
              const firstMemberIndex = state.entities.findIndex((entity) => movingSet.has(entity.id));
              const parentChanges: ParentChange[] = [];
              const entitiesNext = state.entities.map((entity) => {
                if (!movingSet.has(entity.id)) return entity;
                const solved = solveLocalFromWorld(memberWorlds.get(entity.id)!, groupWorld);
                parentChanges.push({ entity, from: getParentWorld(state.entities, entity.parentId), to: groupWorld });
                return {
                  ...entity,
                  parentId: group.id,
                  position: cloneVector(solved.position),
                  rotation: cloneVector(solved.rotation),
                  scale: cloneVector(solved.scale),
                };
              });
              entitiesNext.splice(Math.max(firstMemberIndex, 0), 0, group);

              return {
                entities: entitiesNext,
                selectedEntityIds: [group.id],
                ...withAnimation(state.animation, { states: reparentStates(state.animation.states, parentChanges) }),
              };
            });
            return groupId;
          },
          ungroupEntity: (id) =>
            set((state) => {
              const group = state.entities.find((entity) => entity.id === id);
              const canUngroup =
                group && (group.type === "group" || (group.type === "importedModel" && group.id !== group.rootEntityId));
              if (!canUngroup) return state;

              const childIds = getChildren(state.entities, id).map((child) => child.id);
              const parentWorld = group.parentId ? getEntityWorldMatrix(state.entities, group.parentId) : null;
              const groupWorld = getEntityWorldMatrix(state.entities, id);
              const childSet = new Set(childIds);
              const parentChanges: ParentChange[] = [];

              const entitiesNext = state.entities
                .filter((entity) => entity.id !== id)
                .map((entity) => {
                  if (!childSet.has(entity.id)) return entity;
                  const solved = solveLocalFromWorld(getEntityWorldMatrix(state.entities, entity.id), parentWorld);
                  parentChanges.push({ entity, from: groupWorld, to: parentWorld });
                  return {
                    ...entity,
                    parentId: group.parentId ?? null,
                    position: cloneVector(solved.position),
                    rotation: cloneVector(solved.rotation),
                    scale: cloneVector(solved.scale),
                  };
                });

              // The group's own states and events go with it (and other objects' actions that move
              // it); its children's states keep their place.
              const statesNext = reparentStates(removeStatesOf(state.animation.states, new Set([id])), parentChanges);

              return {
                entities: entitiesNext,
                selectedEntityIds: childIds.length > 0
                  ? childIds
                  : state.selectedEntityIds.filter((selId) => selId !== id),
                ...withAnimation(state.animation, {
                  states: statesNext,
                  events: removeEventsOf(state.animation.events, new Set([id])),
                }),
              };
            }),
          updateEntityTransform: (id, updates) =>
            set((state) => ({
              entities: state.entities.map((entity) =>
                entity.id === id
                  ? {
                    ...entity,
                    ...(updates.position
                      ? { position: cloneVector(updates.position) }
                      : null),
                    ...(updates.rotation
                      ? { rotation: cloneVector(updates.rotation) }
                      : null),
                    ...(updates.scale
                      ? { scale: cloneVector(updates.scale) }
                      : null),
                    ...(updates.color ? { color: updates.color } : null),
                  }
                  : entity,
              ),
            })),
          updateMultipleEntityTransforms: (updatesMap) =>
            set((state) => ({
              entities: state.entities.map((entity) => {
                const updates = updatesMap[entity.id];
                if (!updates) return entity;
                return {
                  ...entity,
                  ...(updates.position ? { position: cloneVector(updates.position) } : null),
                  ...(updates.rotation ? { rotation: cloneVector(updates.rotation) } : null),
                  ...(updates.scale ? { scale: cloneVector(updates.scale) } : null),
                  ...(updates.color ? { color: updates.color } : null),
                };
              }),
            })),
          selectEntity: (id, multi = false) =>
            set((state) => {
              if (!id) return { selectedEntityIds: [] };
              if (multi) {
                const isSelected = state.selectedEntityIds.includes(id);
                return {
                  selectedEntityIds: isSelected
                    ? state.selectedEntityIds.filter(selId => selId !== id)
                    : [...state.selectedEntityIds, id]
                };
              }
              return { selectedEntityIds: [id] };
            }),
          selectEntities: (ids, mode = "replace") =>
            set((state) => {
              if (mode === "replace") {
                return { selectedEntityIds: [...new Set(ids)] };
              }
              if (mode === "add") {
                return { selectedEntityIds: [...new Set([...state.selectedEntityIds, ...ids])] };
              }
              // subtract
              const remove = new Set(ids);
              return { selectedEntityIds: state.selectedEntityIds.filter((id) => !remove.has(id)) };
            }),
          toggleVisibility: (id) =>
            set((state) => ({
              entities: state.entities.map((entity) =>
                entity.id === id ? { ...entity, visible: !entity.visible } : entity,
              ),
            })),
          toggleLock: (id) =>
            set((state) => {
              const target = state.entities.find((entity) => entity.id === id);
              // Locking a group locks its subtree (see isEffectivelyLocked), so
              // drop any selected descendants along with the entity itself.
              const deselect = new Set([id]);
              if (target && !target.locked) {
                getDescendantIds(state.entities, id).forEach((descId) => deselect.add(descId));
              }
              return {
                entities: state.entities.map((entity) =>
                  entity.id === id ? { ...entity, locked: !entity.locked } : entity,
                ),
                selectedEntityIds: state.selectedEntityIds.filter((selId) => !deselect.has(selId)),
              };
            }),
          renameEntity: (id, newName) =>
            set((state) => ({
              entities: state.entities.map((entity) =>
                entity.id === id ? { ...entity, name: newName } : entity,
              ),
            })),
          // Batch rename in one set() so the whole operation is one undo step.
          renameEntities: (updates) =>
            set((state) => ({
              entities: state.entities.map((entity) => {
                const newName = updates[entity.id]?.trim();
                return newName ? { ...entity, name: newName } : entity;
              }),
            })),
          updatePathStrokes: (ids, updates) =>
            set((state) => {
              if (updates.radius !== undefined && !(updates.radius > 0)) return state; // a radius of 0 (or NaN) draws nothing
              const targets = new Set(ids);
              const isTarget = (entity: Entity) => entity.type === "path" && targets.has(entity.id);
              if (!state.entities.some(isTarget)) return state;
              return {
                entities: state.entities.map((entity) =>
                  isTarget(entity) ? { ...entity, stroke: { ...DEFAULT_STROKE, ...entity.stroke, ...updates } } : entity,
                ),
              };
            }),
          addShape: (origin, rotation, outline) => {
            let newId = "";
            set((state) => {
              const entity: Entity = {
                ...createEntity("shape"),
                position: cloneVector(origin),
                rotation: cloneVector(rotation),
                shape: flattenShape({ regions: [{ outline, holes: [] }] }),
                materialLayers: createFlatMaterialLayers(ENTITY_DEFAULTS.shape.color),
              };
              newId = entity.id;
              return { entities: [...state.entities, entity], selectedEntityIds: [entity.id] };
            });
            return newId;
          },
          addPath: (origin, path) => {
            let newId = "";
            set((state) => {
              const entity: Entity = { ...createEntity("path"), position: cloneVector(origin), path: clonePath(path) };
              newId = entity.id;
              return { entities: [...state.entities, entity], selectedEntityIds: [entity.id] };
            });
            return newId;
          },
          updatePath: (id, path) =>
            set((state) => {
              const target = state.entities.find((entity) => entity.id === id);
              if (target?.type !== "path") return state;
              return { entities: state.entities.map((entity) => (entity === target ? { ...entity, path: clonePath(path) } : entity)) };
            }),
          updateShape: (id, shape) =>
            set((state) => {
              const target = state.entities.find((entity) => entity.id === id);
              if (target?.type !== "shape") return state;
              return { entities: state.entities.map((entity) => (entity === target ? { ...entity, shape: flattenShape(shape) } : entity)) };
            }),
          centerOrigin: (id) =>
            set((state) => {
              const target = state.entities.find((entity) => entity.id === id);
              const contours = target?.type === "path" && target.path ? [target.path] : target?.type === "shape" && target.shape ? shapeContours(target.shape) : [];
              const center = pathsCenter(contours);
              if (!target || !center) return state;
              const back: [number, number, number] = [-center[0], -center[1], -center[2]];
              const shift = (path: PathData) => shiftPoints(path, path.points.map((_, index) => index), back);
              // Where the centre is in the parent's space: through the object's own size and turn.
              const offset = new Vector3(...center).multiply(new Vector3(...target.scale)).applyEuler(new Euler(...target.rotation, "XYZ"));
              const moved: Entity = {
                ...target,
                position: [target.position[0] + offset.x, target.position[1] + offset.y, target.position[2] + offset.z],
                ...(target.path ? { path: shift(target.path) } : null),
                ...(target.shape ? { shape: { regions: target.shape.regions.map((region) => ({ outline: shift(region.outline), holes: region.holes.map(shift) })) } } : null),
              };
              return { entities: state.entities.map((entity) => (entity === target ? moved : entity)) };
            }),
          addImportedSvg: (name, items) => {
            let rootId = "";
            set((state) => {
              if (items.length === 0) return state;
              const toEntity = (imported: ImportedSvgItem, entityName: string, parentId?: string): Entity => ({
                ...createEntity(imported.kind),
                name: entityName,
                position: cloneVector(imported.position),
                ...(imported.kind === "path"
                  ? { path: clonePath(imported.path), stroke: { ...imported.stroke } }
                  : {
                      shape: cloneShape(imported.shape),
                      // A flat shape shows from both sides.
                      materialLayers: createFlatMaterialLayers(imported.color),
                    }),
                ...(parentId ? { parentId } : null),
              });

              // The group sits at the drawing's centre (the import's origin), so it turns the word about its middle.
              const group = items.length > 1 ? { ...createEntity("group"), name } : null;
              const counts = { path: 0, shape: 0 };
              const added = group
                ? [group, ...items.map((imported) => toEntity(imported, `${ENTITY_DEFAULTS[imported.kind].name} ${++counts[imported.kind]}`, group.id))]
                : [toEntity(items[0], name)];
              rootId = added[0].id;
              return { entities: [...state.entities, ...added], selectedEntityIds: [rootId], penTool: null };
            });
            return rootId;
          },
          addImagePlane: (name, textureAssetId, aspect, transparent) => {
            let newId = "";
            set((state) => {
              // The picture covers the plane once; clamping keeps its edges from bleeding into each other.
              const image = createImageLayer({ textureAssetId, name, wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping });
              const entity: Entity = {
                ...createEntity("image"),
                name,
                imageAspect: aspect,
                // Unlit, so the picture shows in its own colours whatever the lights; a see-through
                // one blends (its alpha mode).
                materialLayers: [createLightingLayer({ model: "none", doubleSided: true, ...(transparent ? { alphaMode: "BLEND" } : {}) }), image],
              };
              newId = entity.id;
              return { entities: [...state.entities, entity], selectedEntityIds: [entity.id], penTool: null };
            });
            return newId;
          },
          updateSceneCameras: (ids, updates) =>
            set((state) => {
              const targets = new Set(ids);
              const isTarget = (entity: Entity) => entity.type === "camera" && targets.has(entity.id);
              const numbers = [updates.fov, updates.orthoSize, updates.near, updates.far];
              if (numbers.some((value) => value !== undefined && !(Number.isFinite(value) && value > 0))) return state;
              if (!state.entities.some(isTarget)) return state;

              // Field of view is a state value (C6): it goes to the state each camera is shown in, as
              // the Transform panel's edits do; the rest of the lens is the camera's in every state.
              const { fov, ...lens } = updates;
              const states = { ...state.animation.states };
              let isStateEdit = false;
              const entities = state.entities.map((entity) => {
                if (!isTarget(entity)) return entity;
                const shown = fov === undefined ? null : selectViewedObjectState(state, entity.id);
                if (shown) {
                  states[shown.id] = { ...shown, values: { ...shown.values, fov } };
                  isStateEdit = true;
                }
                const own = shown || fov === undefined ? lens : { ...lens, fov };
                return Object.keys(own).length > 0 ? { ...entity, camera: { ...DEFAULT_SCENE_CAMERA, ...entity.camera, ...own } } : entity;
              });
              return {
                ...(entities.some((entity, index) => entity !== state.entities[index]) ? { entities } : null),
                ...(isStateEdit ? { animation: { ...state.animation, states } } : null),
              };
            }),
          updateShapeSolids: (ids, updates) =>
            set((state) => {
              const valid = Object.values(updates).every((value) => value === undefined || value >= 0);
              const targets = new Set(ids);
              const isTarget = (entity: Entity) => entity.type === "shape" && targets.has(entity.id);
              if (!valid || !state.entities.some(isTarget)) return state;
              return { entities: state.entities.map((entity) => (isTarget(entity) ? { ...entity, ...updates } : entity)) };
            }),
          convertShapesToPaths: (ids) => {
            const { entities, readOnlyReason, isPreviewMode } = get();
            if (readOnlyReason || isPreviewMode) return 0;
            const reach = new Set([...ids, ...ids.flatMap((id) => [...getDescendantIds(entities, id)])]);
            // The maths runs before the store is written: it's the slow part.
            const converted = new Map<string, CenterLines>();
            entities.forEach((entity) => {
              if (entity.type !== "shape" || !reach.has(entity.id) || !entity.shape) return;
              const lines = shapeCenterLines(entity.shape);
              if (lines.paths.length > 0) converted.set(entity.id, lines);
            });
            if (converted.size === 0) return 0;

            set((state) => ({
              entities: state.entities.flatMap((entity) => {
                const lines = converted.get(entity.id);
                if (!lines || entity.type !== "shape") return [entity];
                const stroke = { radius: Math.max(MIN_IMPORT_RADIUS, lines.radius), caps: "round" as const };
                const { shape: _shape, extrusion: _extrusion, bevel: _bevel, ...rest } = entity;
                const asPath = (path: PathData): Entity => ({ ...rest, type: "path", path: clonePath(path), stroke: { ...stroke }, trimStart: 0, trimEnd: 1 });
                const [first, ...others] = lines.paths;
                return [
                  asPath(first),
                  ...others.map((path, i) => ({
                    ...cloneEntity(asPath(path)),
                    id: createEntityId(),
                    name: `${entity.name} (${i + 2})`,
                    materialLayers: entity.materialLayers?.map((layer) => ({ ...cloneMaterialLayer(layer), id: createEntityId() })),
                  })),
                ];
              }),
              // The pen was editing a shape that's now a path: start again from it.
              penTool: state.penTool?.pathId && converted.has(state.penTool.pathId) ? null : state.penTool,
            }));
            return converted.size;
          },
          // Viewport / Projection
          activeTransformTool: "translate",
          projectionMode: "perspective",
          transformSpace: "world",
          penTool: null,
          // Playing and view only are for looking, so the pen doesn't turn on then.
          setPenTool: (penTool) =>
            set((state) =>
              penTool && (state.readOnlyReason || state.isPreviewMode || state.previewingActionId)
                ? state
                : { penTool, ...(penTool ? { depthEdit: null } : null) },
            ),
          depthEdit: null,
          setDepthEdit: (entityId) =>
            set((state) =>
              entityId && (state.readOnlyReason || state.isPreviewMode || state.previewingActionId)
                ? state
                : { depthEdit: entityId, ...(entityId ? { penTool: null } : null) },
            ),

          sceneSettings: initialSceneDefaults,
          postProcessing: initialPostProcessingDefaults,

          // Frame
          hudOverlay: "None",
          viewportZoom: 100,
          frame: initialFrameDefaults,

          // Play Mode / Preview
          isPreviewMode: false,
          // Play takes over from a ▶ preview, which doesn't come back after Stop. Both end the pen.
          setPreviewMode: (active) => set({ isPreviewMode: active, previewingActionId: null, ...(active ? { penTool: null, depthEdit: null } : null) }),
          previewingActionId: null,
          setPreviewingAction: (actionId) => set({ previewingActionId: actionId, ...(actionId ? { penTool: null, depthEdit: null } : null) }),

          readOnlyReason: null,
          setReadOnly: (reason) => {
            api.setState({ readOnlyReason: reason, ...(reason ? { penTool: null, depthEdit: null } : null) });

            if (reason) {
              // There's nothing to undo into: the scene can't change here, and it's reloaded from
              // the cloud before editing resumes.
              useEditorStore.temporal.getState().clear();
            }
          },
          pendingImportCount: 0,
          adjustPendingImports: (delta) =>
            set((state) => ({ pendingImportCount: Math.max(0, state.pendingImportCount + delta) })),

          animation: createEmptyAnimation(),
          viewedStates: {},
          setViewedState: (entityId, stateId) =>
            set((state) => {
              const viewedStates = { ...state.viewedStates };
              if (stateId) {
                viewedStates[entityId] = stateId;
              } else {
                delete viewedStates[entityId];
              }
              return { viewedStates };
            }),
          // A new state starts as a snapshot of the pose on screen (the shown state's, or Base), so
          // later changes to Base don't reach it.
          addState: (entityId) => {
            let stateId = "";
            set((state) => {
              const entity = state.entities.find((each) => each.id === entityId);
              if (!entity) return state;
              const pose = resolveState(entity, selectViewedObjectState(state, entityId));
              const objectState = { ...createObjectState(state.animation.states, entityId), values: cloneStateValues(withoutLook(pose)) };
              stateId = objectState.id;
              return {
                animation: { ...state.animation, states: { ...state.animation.states, [objectState.id]: objectState } },
                viewedStates: { ...state.viewedStates, [entityId]: objectState.id },
              };
            });
            return stateId;
          },
          renameState: (stateId, name) => {
            const trimmed = name.trim();
            if (trimmed) set((state) => updatingState(state, stateId, (objectState) => ({ ...objectState, name: trimmed })));
          },
          // An object shown in the removed state is shown in Base (its viewedStates entry stays, so
          // undoing the removal shows the state again).
          removeState: (stateId) =>
            set((state) => {
              if (!state.animation.states[stateId]) return state;
              const states = { ...state.animation.states };
              delete states[stateId];
              return { animation: { ...state.animation, states } };
            }),
          setStateValues: (stateId, values) =>
            set((state) =>
              updatingState(state, stateId, (objectState) => ({
                ...objectState,
                values: { ...objectState.values, ...cloneStateValues(values) },
              })),
            ),
          clearStateValue: (stateId, key) =>
            set((state) =>
              updatingState(state, stateId, (objectState) => {
                const values = { ...objectState.values };
                delete values[key];
                return { ...objectState, values };
              }),
            ),
          updateShownTransforms: (updates) =>
            set((state) => {
              const states = { ...state.animation.states };
              const baseUpdates = new Map<string, StateValues>();
              let isStateEdit = false;

              for (const [entityId, values] of Object.entries(updates)) {
                const shown = selectViewedObjectState(state, entityId);
                if (shown) {
                  states[shown.id] = { ...shown, values: { ...shown.values, ...cloneStateValues(values) } };
                  isStateEdit = true;
                } else {
                  baseUpdates.set(entityId, cloneStateValues(values));
                }
              }

              return {
                ...(baseUpdates.size > 0
                  ? { entities: state.entities.map((entity) => (baseUpdates.has(entity.id) ? { ...entity, ...baseUpdates.get(entity.id) } : entity)) }
                  : null),
                ...(isStateEdit ? { animation: { ...state.animation, states } } : null),
              };
            }),
          addEvent: (ownerId, trigger) => {
            let eventId = "";
            set((state) => {
              if (!state.entities.some((entity) => entity.id === ownerId)) return state;
              const event = createEvent(state.animation.events, state.animation.states, ownerId, trigger);
              eventId = event.id;
              return withAnimation(state.animation, { events: { ...state.animation.events, [event.id]: event } })!;
            });
            return eventId;
          },
          updateEvent: (eventId, updates) =>
            set((state) =>
              updatingEvent(state, eventId, (event) => ({
                ...event,
                ...(updates.trigger ? { trigger: updates.trigger } : null),
                ...(updates.key ? { key: updates.key } : null),
                ...(updates.actions ? { actions: updates.actions.map(cloneAction) } : null),
              })),
            ),
          removeEvent: (eventId) =>
            set((state) => {
              if (!state.animation.events[eventId]) return state;
              const events = { ...state.animation.events };
              delete events[eventId];
              return withAnimation(state.animation, { events })!;
            }),

          updatePostProcessing: (updates) =>
            set((state) => ({
              postProcessing: deepMerge(state.postProcessing, updates),
            })),
          updateSceneSettings: (updates) =>
            set((state) => ({
              sceneSettings: deepMerge(state.sceneSettings, updates),
            })),
          updateFrameSettings: (updates) =>
            set((state) => ({
              frame: deepMerge(state.frame, updates),
            })),
          materials: {},
          createMaterialAsset: (fromEntityId) => {
            let assetId = "";
            set((state) => {
              const source = fromEntityId ? getEntityIndex(state.entities).byId.get(fromEntityId) : undefined;
              if (fromEntityId && !(source && canUseMaterialAsset(source))) return state;
              const sourceOpacity = source ? opacityOf(source, state.materials) : 1;
              const asset: MaterialAsset = {
                id: createEntityId(),
                name: nextMaterialAssetName(state.materials),
                layers: source ? copyLayers(layersOf(source, state.materials)!) : createMaterialAssetLayers(),
                // The object's opacity becomes the material's.
                ...(sourceOpacity < 1 ? { opacity: sourceOpacity } : null),
              };
              assetId = asset.id;
              return {
                materials: { ...state.materials, [asset.id]: asset },
                ...(source ? { entities: state.entities.map((entity) => (entity === source ? attached(entity, asset.id) : entity)) } : null),
                // An asset is one look in every state.
                ...(source ? withAnimation(state.animation, { states: withoutStateLooks(state.animation.states, new Set([source.id])) }) : null),
              };
            });
            // Empty when the store refused it (view only): nothing was made.
            return get().materials[assetId] ? assetId : "";
          },
          addMaterialAsset: (source) => {
            const opacity = assetOpacity(source);
            const asset: MaterialAsset = {
              id: createEntityId(),
              name: source.name.trim() || nextMaterialAssetName(get().materials),
              layers: copyLayers(source.layers),
              ...(opacity < 1 ? { opacity } : null),
            };
            set((state) => ({ materials: { ...state.materials, [asset.id]: asset } }));
            // Empty when the store refused it (view only): nothing was added.
            return get().materials[asset.id] ? asset.id : "";
          },
          setMaterialAssetOpacity: (assetId, opacity) =>
            set((state) => {
              const materials = withAssetOpacities(state.materials, { [assetId]: opacity });
              return materials === state.materials ? state : { materials };
            }),
          renameMaterialAsset: (assetId, name) =>
            set((state) => {
              const asset = state.materials[assetId];
              const trimmed = name.trim();
              if (!asset || !trimmed || trimmed === asset.name) return state;
              return { materials: { ...state.materials, [assetId]: { ...asset, name: trimmed } } };
            }),
          removeMaterialAsset: (assetId) =>
            set((state) => {
              if (!state.materials[assetId]) return state;
              const { [assetId]: _removed, ...materials } = state.materials;
              const usesIt = state.entities.some((entity) => entity.materialAssetId === assetId);
              return {
                materials,
                ...(usesIt ? { entities: state.entities.map((entity) => (entity.materialAssetId === assetId ? detached(entity, state.materials) : entity)) } : null),
              };
            }),
          applyMaterialAsset: (assetId, entityIds) =>
            set((state) => {
              const asset = state.materials[assetId];
              if (!asset) return state;
              const ids = new Set(entityIds);
              const entities = state.entities.map((entity) =>
                ids.has(entity.id) && canUseMaterialAsset(entity) && entity.materialAssetId !== assetId ? attached(entity, assetId) : entity,
              );
              if (!entities.some((entity, index) => entity !== state.entities[index])) return state;
              // An asset is one look in every state: the colours and opacities these objects' states set go, in the same undo step.
              const applied = new Set(entities.filter((entity, index) => entity !== state.entities[index]).map((entity) => entity.id));
              return { entities, ...withAnimation(state.animation, { states: withoutStateLooks(state.animation.states, applied) }) };
            }),
          detachMaterialAsset: (entityIds) =>
            set((state) => {
              const ids = new Set(entityIds);
              const entities = state.entities.map((entity) => (ids.has(entity.id) ? detached(entity, state.materials) : entity));
              return entities.some((entity, index) => entity !== state.entities[index]) ? { entities } : state;
            }),
          addMaterialLayer: (ownerId, layerType, depthFar) =>
            set((state) =>
              changeLayers(state, ownerId, (layers) => {
                if (layerType === "lighting") {
                  return layers.some((layer) => layer.type === "lighting") ? layers : [createLightingLayer(), ...layers];
                }
                if (!isColorLayerType(layerType)) return layers;
                // A new Color layer starts as the colour of the one it goes over, so adding one changes nothing yet.
                const newLayer = createPaintLayer(layerType as PaintLayerType, depthFar, colorLayerOf(layers)?.color ?? "#ffffff");
                const index = layerType === "fresnel" ? 0 : newLayerIndex(layers);
                return [...layers.slice(0, index), newLayer, ...layers.slice(index)];
              }),
            ),
          updateShownLooks: (updates) =>
            set((state) => {
              const { byId } = getEntityIndex(state.entities);
              const states = { ...state.animation.states };
              let isStateEdit = false;
              const baseOpacities: Record<string, number> = {};
              const assetOpacities: Record<string, number> = {};
              const baseColors: Record<string, LayerChange> = {};

              for (const [entityId, look] of Object.entries(updates)) {
                const entity = byId.get(entityId);
                if (!entity?.materialLayers) continue;
                const hasColorLayer = !!colorLayerOf(layersOf(entity, state.materials));
                const color = hasColorLayer ? look.color : undefined;
                const shown = selectViewedObjectState(state, entityId);
                // An object on a material asset is the asset's colour and opacity in every state: both edit the asset.
                const asset = assetOf(entity, state.materials);
                const stateColor = shown && !entity.materialAssetId ? color : undefined;
                if (color !== undefined && stateColor === undefined) baseColors[entityId] = (layers) => withTopColor(layers, color);
                if (entity.materialAssetId) {
                  if (asset && look.opacity !== undefined) assetOpacities[asset.id] = look.opacity;
                } else if (shown) {
                  const values: StateValues = {
                    ...(stateColor !== undefined ? { color: stateColor } : null),
                    ...(look.opacity !== undefined ? { opacity: Math.min(1, Math.max(0, look.opacity)) } : null),
                  };
                  if (Object.keys(values).length === 0) continue;
                  // `states[shown.id]`, not `shown`: nothing here edits a state twice, but it costs nothing to be safe.
                  states[shown.id] = { ...states[shown.id], values: { ...states[shown.id].values, ...values } };
                  isStateEdit = true;
                } else {
                  if (look.opacity !== undefined) baseOpacities[entityId] = look.opacity;
                }
              }

              // The colours first (an asset's stack, or the objects' own), then the opacities on top.
              const stacks = changeStacks(state, baseColors) as Partial<EditorState>;
              const entities = withOpacities(stacks.entities ?? state.entities, baseOpacities);
              const materials = withAssetOpacities(stacks.materials ?? state.materials, assetOpacities);
              if (entities === state.entities && materials === state.materials && !isStateEdit) return state;
              return {
                ...(entities !== state.entities ? { entities } : null),
                ...(materials !== state.materials ? { materials } : null),
                ...(isStateEdit ? { animation: { ...state.animation, states } } : null),
              };
            }),
          removeMaterialLayer: (ownerId, layerId) =>
            set((state) =>
              changeLayers(state, ownerId, (layers) => {
                const layer = layers.find((each) => each.id === layerId);
                return layer && canRemoveLayer(layers, layer) ? layers.filter((each) => each.id !== layerId) : layers;
              }),
            ),
          switchMaterialLayerType: (ownerId, layerId, type, depthFar) =>
            set((state) =>
              changeLayers(state, ownerId, (layers) => {
                const layer = layers.find((each) => each.id === layerId);
                if (!layer || layer.type === type || !canSwitchLayerType(layers, layer, type)) return layers;
                const color = colorLayerOf(layers.filter((each) => each.id !== layerId))?.color;
                return layers.map((each) => (each.id === layerId ? switchLayerType(each, type, depthFar, color) : each));
              }),
            ),
          moveMaterialLayer: (ownerId, layerId, toIndex) =>
            set((state) => changeLayers(state, ownerId, (layers) => moveLayer(layers, layerId, toIndex))),
          setEntityOpacity: (opacities) =>
            set((state) => {
              const entities = withOpacities(state.entities, opacities);
              return entities === state.entities ? state : { entities };
            }),
          updateMaterialLayer: (ownerId, layerId, updates) => set((state) => changeLayers(state, ownerId, withLayerUpdates(layerId, updates))),
          updateMultipleEntityMaterialLayers: (updatesMap) =>
            set((state) =>
              changeStacks(
                state,
                Object.fromEntries(Object.entries(updatesMap).map(([ownerId, change]) => [ownerId, withLayerUpdates(change.layerId, change.updates)])),
              ),
            ),
          // Replaces an entity's whole layer stack. Used when hydrating imported models
          // (viewport/importedModels.ts) to write the layers derived from an imported mesh's
          // parsed glTF material.
          setEntityMaterialLayers: (entityId, layers, opacity) =>
            set((state) => ({
              entities: state.entities.map((entity) =>
                entity.id === entityId
                  ? {
                      ...entity,
                      materialLayers: layers.map(cloneMaterialLayer),
                      ...(opacity !== undefined && opacity !== 1 ? { opacity } : null),
                    }
                  : entity,
              ),
            })),
          loadScene: (content) => {
            const savedProfiles = Object.values(content?.cameraProfiles ?? {}).map(cloneCameraProfile);
            const cameraProfiles: Record<string, CameraProfile> = {
              [DEFAULT_CAMERA_PROFILE_ID]: cloneCameraProfile(DEFAULT_CAMERA_PROFILE),
              ...Object.fromEntries(savedProfiles.map((profile) => [profile.id, profile])),
            };
            // A profile, or a scene camera (scene/activeCamera.ts); anything else is the personal camera.
            const activeProfileId =
              content?.activeProfileId && (cameraProfiles[content.activeProfileId] || sceneCameraEntity(content.entities, content.activeProfileId))
                ? content.activeProfileId
                : DEFAULT_CAMERA_PROFILE_ID;

            // Past the read-only guard: a read-only tab shows the latest saved scene through this too.
            api.setState({
              entities: content ? content.entities.map(cloneEntity) : createStartingEntities(),
              // Deep-merged over the defaults, so a setting added since the scene was saved keeps
              // its default instead of coming back undefined.
              sceneSettings: deepMerge(initialSceneDefaults, content?.sceneSettings ?? {}),
              postProcessing: deepMerge(initialPostProcessingDefaults, content?.postProcessing ?? {}),
              frame: deepMerge(initialFrameDefaults, content?.frame ?? {}),
              cameraProfiles,
              activeProfileId,
              animation: cloneAnimation(content?.animation),
              viewedStates: { ...content?.viewedStates },
              materials: structuredClone(content?.materials ?? {}),
              selectedEntityIds: [],
              isPreviewMode: false,
              previewingActionId: null,
              penTool: null,
              depthEdit: null,
            });

            // The editor no longer reloads the page between scenes, so history would otherwise
            // carry over; the load itself also shouldn't be an undoable step.
            useEditorStore.temporal.getState().clear();
          },
          setEditorState: (updates) => set((state) => ({ ...state, ...updates })),
        })),
        {
          // Since v17 this holds only editor preferences; the scene itself is saved in the cloud
          // (utils/sceneLibrary.ts) and loaded with loadScene. The key keeps its name from when it
          // held the scene.
          name: "libre3d-scene-state",
          version: 19,
          storage: createJSONStorage(() => localStorage),
          // Before v17 the scene was saved here too. Scenes live in the cloud now and nothing saved
          // before then is kept, so an older blob keeps only the editor preferences (the fields
          // partialize saves below, none of which ever changed shape).
          migrate: (persistedState: any, version: number) => {
            if (version < 17) {
              return Object.fromEntries(
                PERSISTED_PREFERENCES.filter((key) => persistedState?.[key] !== undefined).map((key) => [key, persistedState[key]]),
              );
            }

            // v18 added `materials` (material assets) to the scene's part of the store. Scenes aren't
            // kept here, so a v17 blob's preferences carry over as they are. So does a v18 blob's:
            // v19 changed the shape of `postProcessing` (the effects), which is the scene's too.
            return persistedState;
          },
          partialize: (state) =>
            Object.fromEntries(PERSISTED_PREFERENCES.map((key) => [key, state[key]])) as Pick<
              EditorState,
              (typeof PERSISTED_PREFERENCES)[number]
            >,
          // Deep-merge nested objects (sceneSettings, postProcessing, etc.) so that
          // new fields added to initialSceneDefaults always survive old saves that
          // are missing those keys.  Without this, Zustand's default shallow merge
          // replaces the entire sceneSettings object, dropping any key not present
          // in the persisted copy.
          merge: (persistedState: any, currentState: EditorState) => deepMerge(currentState, persistedState),
        }
      ),
      {
        // What undo restores. Not the cameras: the view changes every frame of an orbit, and undo
        // shouldn't move it.
        partialize: (state) => ({
          entities: state.entities,
          sceneSettings: state.sceneSettings,
          postProcessing: state.postProcessing,
          frame: state.frame,
          animation: state.animation,
          materials: state.materials,
        }),
        // Only record a step when something undo restores changed. Every action replaces what it
        // changes, so comparing references is enough; without this, selecting an object or picking
        // a state to view added a step that undid nothing.
        equality: shallow,
      }
    )
  )
);

// zundo wraps set() to snapshot partialize(get()) first, and get() is still undefined while create()
// runs, so persist's first hydration throws right after building the loaded state. The store still
// starts from that state (persist returns it), but a migrated state is never written back and
// hasHydrated() stays false: until something else is set, every load migrates again. Hydrating
// again now that the store exists writes the migration back once. The load is not an undoable step.
if (!useEditorStore.persist.hasHydrated()) {
  void useEditorStore.persist.rehydrate();
  useEditorStore.temporal.getState().clear();
}

// Undo and redo put `entities` back but not the selection, which could then name an object that's
// gone, with the gizmo still attached to it. Not an undo step: nothing undo restores changes.
useEditorStore.subscribe(
  (state) => state.entities,
  (entities) => {
    const { selectedEntityIds } = useEditorStore.getState();
    if (selectedEntityIds.length === 0) return;
    const { byId } = getEntityIndex(entities);
    const stillThere = selectedEntityIds.filter((id) => byId.has(id));
    if (stillThere.length < selectedEntityIds.length) useEditorStore.setState({ selectedEntityIds: stillThere });
  },
);

// Dev server only. A hot update of this module, or of anything it imports, would hand the open
// editor a new store holding the starter scene while a cloud scene is still open, and autosave
// would save that over the scene. Reloading the page instead reopens the scene from the cloud.
if (import.meta.hot) {
  import.meta.hot.accept(() => window.location.reload());
}
