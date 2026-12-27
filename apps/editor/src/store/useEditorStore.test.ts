import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initialFrameDefaults, initialPostProcessingDefaults, initialSceneDefaults } from "../scene/defaults";
import { createDepthLayer } from "../scene/entityFactories";
import { stubBrowserGlobals, type BrowserStubs } from "../testing/browserStubs";
import { collectAssetRefs } from "../utils/sceneAssets";
import { CURRENT_SCENE_SCHEMA_VERSION, parseSceneDocument, toSceneDocument } from "../utils/sceneDocument";
import type { SceneAction } from "../animation/actions";
import type { TransitionAction } from "../animation/transitions";
import type { PathData, PathPoint } from "../paths/pathGeometry";
import type { ImportedPath, ImportedSvgItem } from "../paths/svgImport";
import type { ShapeData } from "../paths/shapeGeometry";
import type { Entity } from "./useEditorStore";

/** An event's actions, as the transitions these tests give it. */
const transitionsOf = (actions: SceneAction[]) => actions as TransitionAction[];

const EDITOR_KEY = "libre3d-scene-state";
const PREFERENCE_KEYS = ["activeTransformTool", "hudOverlay", "projectionMode", "transformSpace", "viewportZoom"];

let browser: BrowserStubs;

// The store hydrates from localStorage (and migrates) while its module loads, so each test seeds
// storage first and then loads a fresh copy.
const loadStore = async () => {
  vi.resetModules();
  return import("./useEditorStore");
};

const persisted = () => JSON.parse(browser.localStorage.getItem(EDITOR_KEY) ?? "null");

const entity = (id: string, overrides: Partial<Entity> = {}): Entity => ({
  id,
  type: "cube",
  name: "Cube",
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
  visible: true,
  locked: false,
  parentId: null,
  ...overrides,
});

const light = entity("directional-light-1", { type: "directionalLight", name: "Directional Light", position: [5, 8, 4], color: "#ffffff" });

const seedEditorState = (state: Record<string, unknown>, version: number) =>
  browser.localStorage.setItem(EDITOR_KEY, JSON.stringify({ state, version }));

beforeEach(() => {
  browser = stubBrowserGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("persist migration (v17: preferences only; v18 and v19: scene shape only, no change)", () => {
  it("keeps only editor preferences from an older blob; the scene saved there is dropped", async () => {
    seedEditorState(
      {
        entities: [entity("cube-1", { position: [1, 2, 3] }), light, entity("sphere-1", { type: "sphere", name: "Sphere" })],
        selectedEntityIds: ["cube-1"],
        sceneSettings: { bgColor: "#123456" },
        projectionMode: "orthographic",
        viewportZoom: 66,
      },
      16,
    );

    const { useEditorStore } = await loadStore();
    const state = useEditorStore.getState();

    expect(persisted().version).toBe(19);
    expect(Object.keys(persisted().state).sort()).toEqual(PREFERENCE_KEYS);
    expect(state).toMatchObject({ projectionMode: "orthographic", viewportZoom: 66, selectedEntityIds: [] });
    // The starter scene, not the old one: scenes are opened from the cloud.
    expect(state.entities.map((e) => e.type)).toEqual(["cube", "directionalLight"]);
    expect(state.sceneSettings.bgColor).not.toBe("#123456");
  });

  it("drops the stray keys of a much older blob (v11) instead of merging them into the store", async () => {
    seedEditorState({ selectedEntityId: "box", bgColor: "#ff0000", toneMap: "ACES Filmic", viewportZoom: 80 }, 11);

    const { useEditorStore } = await loadStore();
    const state = useEditorStore.getState() as unknown as Record<string, unknown>;

    expect(state.viewportZoom).toBe(80);
    expect(state).not.toHaveProperty("selectedEntityId");
    expect(state).not.toHaveProperty("bgColor");
    expect(state).not.toHaveProperty("toneMap");
  });

  it("writes the migrated state back right away, so the next load doesn't migrate again", async () => {
    seedEditorState({ entities: [entity("sphere-1", { type: "sphere", name: "Sphere" })] }, 16);

    const { useEditorStore } = await loadStore();

    expect(useEditorStore.persist.hasHydrated()).toBe(true);
    expect(persisted().version).toBe(19);
    expect(useEditorStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("starts from defaults in a browser with nothing saved", async () => {
    const { useEditorStore } = await loadStore();

    expect(useEditorStore.persist.hasHydrated()).toBe(true);
    expect(useEditorStore.getState().entities.map((e) => e.type)).toEqual(["cube", "directionalLight"]);
  });

  it("saves only editor preferences while editing; the scene goes to the cloud instead", async () => {
    const { useEditorStore } = await loadStore();

    useEditorStore.getState().addEntity("torus");
    useEditorStore.getState().setEditorState({ viewportZoom: 150 });

    expect(Object.keys(persisted().state).sort()).toEqual(PREFERENCE_KEYS);
    expect(persisted().state.viewportZoom).toBe(150);
  });
});

describe("loadScene", () => {
  it("opens a new scene with the starter content and clears selection, preview, and undo history", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().addEntity("torus");
    useEditorStore.getState().setPreviewMode(true);

    useEditorStore.getState().loadScene(null);

    const state = useEditorStore.getState();
    expect(state.entities.map((e) => e.type)).toEqual(["cube", "directionalLight"]);
    expect(state).toMatchObject({ selectedEntityIds: [], isPreviewMode: false });
    expect(useEditorStore.temporal.getState().pastStates).toHaveLength(0);
  });

  it("lights a new scene with the environment, and an old one the way it was saved", async () => {
    const { useEditorStore, selectSceneContent } = await loadStore();
    const { parseSceneDocument, toSceneDocument } = await import("../utils/sceneDocument");

    useEditorStore.getState().loadScene(null);
    expect(useEditorStore.getState().sceneSettings.environment).toEqual({ enabled: true, intensity: 1 });

    const { environment: _environment, ...v3Settings } = useEditorStore.getState().sceneSettings;
    const v3 = { ...toSceneDocument({ ...selectSceneContent(useEditorStore.getState()), sceneSettings: v3Settings as never }), schemaVersion: 3 };
    const parsed = parseSceneDocument(JSON.parse(JSON.stringify(v3)));
    useEditorStore.getState().loadScene(parsed.ok ? parsed.content : null);

    expect(useEditorStore.getState().sceneSettings.environment).toEqual({ enabled: false, intensity: 1 });
  });

  it("opens a scene from before the effects were drawn with every effect off", async () => {
    const { useEditorStore, selectSceneContent } = await loadStore();
    const { parseSceneDocument, toSceneDocument } = await import("../utils/sceneDocument");

    // What such a scene holds: the old defaults, bloom and a vignette on, never drawn.
    const v5Effects = { enabled: true, bloom: { enabled: true, intensity: 40 }, vignette: { enabled: true, intensity: 15 }, ssao: { enabled: false } };
    const v5 = { ...toSceneDocument({ ...selectSceneContent(useEditorStore.getState()), postProcessing: v5Effects as never }), schemaVersion: 5 };
    const parsed = parseSceneDocument(JSON.parse(JSON.stringify(v5)));
    useEditorStore.getState().loadScene(parsed.ok ? parsed.content : null);

    expect(useEditorStore.getState().postProcessing).toEqual(initialPostProcessingDefaults);
  });

  it("gives every new scene a fresh cube ID", async () => {
    const { useEditorStore } = await loadStore();

    useEditorStore.getState().loadScene(null);
    const firstCube = useEditorStore.getState().entities[0].id;
    useEditorStore.getState().loadScene(null);

    expect(useEditorStore.getState().entities[0].id).not.toBe(firstCube);
  });

  it("deep-merges saved settings over the current defaults, so settings added since keep their defaults", async () => {
    const { useEditorStore } = await loadStore();

    useEditorStore.getState().loadScene({
      entities: [light],
      sceneSettings: { bgColor: "#123456", lights: { intensity: 2 } },
      postProcessing: { bloom: { enabled: true } },
    });

    const state = useEditorStore.getState();
    expect(state.sceneSettings).toEqual({
      ...initialSceneDefaults,
      bgColor: "#123456",
      lights: { ...initialSceneDefaults.lights, intensity: 2 },
    });
    expect(state.postProcessing.bloom).toEqual({ ...initialPostProcessingDefaults.bloom, enabled: true });
    expect(state.frame).toEqual(initialFrameDefaults);
  });

  it("always keeps the personal camera, and falls back to it from an unknown active profile", async () => {
    const { useEditorStore } = await loadStore();
    const wide = { id: "wide", name: "Wide", position: [0, 10, 20] as [number, number, number], target: [0, 0, 0] as [number, number, number], fov: 70, near: 0.1, far: 1000, zoom: 1 };

    useEditorStore.getState().loadScene({ entities: [light], cameraProfiles: { wide }, activeProfileId: "wide" });
    expect(Object.keys(useEditorStore.getState().cameraProfiles).sort()).toEqual(["personal", "wide"]);
    expect(useEditorStore.getState().activeProfileId).toBe("wide");

    useEditorStore.getState().loadScene({ entities: [light], cameraProfiles: { wide }, activeProfileId: "deleted-camera" });
    expect(useEditorStore.getState().activeProfileId).toBe("personal");
  });

  it("copies what it loads, so the caller's objects never become live store state", async () => {
    const { useEditorStore } = await loadStore();
    const saved = [entity("cube-1", { position: [1, 2, 3] })];

    useEditorStore.getState().loadScene({ entities: saved });
    saved[0].position[0] = 99;

    expect(useEditorStore.getState().entities[0].position).toEqual([1, 2, 3]);
  });

  it("starts undo history over: Ctrl+Z can't reach back into the previous scene", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().addEntity("torus");
    useEditorStore.getState().addEntity("sphere");

    useEditorStore.getState().loadScene({ entities: [light] });
    useEditorStore.temporal.getState().undo();

    expect(useEditorStore.getState().entities.map((e) => e.id)).toEqual(["directional-light-1"]);
  });
});

describe("undo history", () => {
  it("records a step only when the scene changed, not for selecting or viewing a state", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [entity("cube-1"), light] });
    const store = useEditorStore.getState();

    store.selectEntity("cube-1");
    const stateId = store.addState("cube-1");
    store.setViewedState("cube-1", null);
    store.setViewedState("cube-1", stateId);
    store.setEditorState({ viewportZoom: 140 });
    store.selectEntity("directional-light-1");

    expect(useEditorStore.temporal.getState().pastStates).toHaveLength(1);
  });

  it("drops an object that undo removes from the selection, and redo still brings it back", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [entity("cube-1"), light] });
    const sphereId = useEditorStore.getState().addEntity("sphere");
    useEditorStore.getState().selectEntities(["cube-1", sphereId]);

    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().selectedEntityIds).toEqual(["cube-1"]);

    useEditorStore.temporal.getState().redo();
    expect(useEditorStore.getState().entities.some((e) => e.id === sphereId)).toBe(true);
  });

  it("leaves the camera out: moving the view records nothing, and undo doesn't move it", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [entity("cube-1"), light] });
    const store = useEditorStore.getState();

    store.updateProfileData("personal", { position: [1, 1, 1] });
    expect(useEditorStore.temporal.getState().pastStates).toHaveLength(0);

    store.updateEntityTransform("cube-1", { position: [4, 0, 0] });
    store.updateProfileData("personal", { position: [9, 9, 9], fov: 30 });
    useEditorStore.temporal.getState().undo();

    expect(useEditorStore.getState().entities.find((e) => e.id === "cube-1")?.position).toEqual([0, 0, 0]);
    expect(useEditorStore.getState().cameraProfiles.personal).toMatchObject({ position: [9, 9, 9], fov: 30 });
  });
});

describe("read-only (the scene is open for editing elsewhere)", () => {
  const viewOnlyStore = async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene({
      entities: [entity("cube-1"), light],
      animation: { states: { up: { id: "up", targetId: "cube-1", name: "Up", order: 0, values: { position: [0, 2, 0] } } } },
    });
    useEditorStore.getState().setReadOnly("openElsewhere");
    return useEditorStore;
  };

  it("drops every action that would change the scene's content", async () => {
    const useEditorStore = await viewOnlyStore();
    const before = useEditorStore.getState();
    const store = useEditorStore.getState();

    store.addEntity("torus");
    store.removeEntity(["cube-1"]);
    store.duplicateEntity(["cube-1"]);
    store.groupEntities(["cube-1", "directional-light-1"]);
    store.renameEntity("cube-1", "Renamed");
    store.toggleVisibility("cube-1");
    store.updateEntityTransform("cube-1", { position: [5, 5, 5] });
    store.updateSceneSettings({ bgColor: "#ff0000" });
    store.updatePostProcessing({ bloom: { enabled: true } });
    store.updateFrameSettings({ mode: "fixed" });
    store.addMaterialLayer("cube-1", "color");
    store.setEditorState({ sceneSettings: { ...before.sceneSettings, bgColor: "#00ff00" } });
    store.addState("cube-1");
    store.renameState("up", "Renamed");
    store.setStateValues("up", { position: [5, 5, 5] });
    store.clearStateValue("up", "position");
    store.removeState("up");

    const after = useEditorStore.getState();
    expect(after.entities).toBe(before.entities);
    expect(after.sceneSettings).toBe(before.sceneSettings);
    expect(after.postProcessing).toBe(before.postProcessing);
    expect(after.frame).toBe(before.frame);
    expect(after.animation).toBe(before.animation);
  });

  it("drops a mixed update whole rather than applying part of it", async () => {
    const useEditorStore = await viewOnlyStore();
    const before = useEditorStore.getState();

    useEditorStore.getState().setEditorState({ viewportZoom: 140, frame: { ...before.frame, width: 640 } });

    expect(useEditorStore.getState()).toMatchObject({ viewportZoom: before.viewportZoom, frame: before.frame });
  });

  it("still lets you select, move the camera, and change editor preferences", async () => {
    const useEditorStore = await viewOnlyStore();

    useEditorStore.getState().selectEntity("cube-1");
    useEditorStore.getState().updateProfileData("personal", { position: [9, 9, 9] });
    useEditorStore.getState().setEditorState({ viewportZoom: 140, activeTransformTool: "rotate" });

    expect(useEditorStore.getState()).toMatchObject({ selectedEntityIds: ["cube-1"], viewportZoom: 140, activeTransformTool: "rotate" });
    expect(useEditorStore.getState().cameraProfiles.personal.position).toEqual([9, 9, 9]);
  });

  it("still lets you look at an object's states", async () => {
    const useEditorStore = await viewOnlyStore();
    const { selectViewedObjectState } = await import("./useEditorStore");

    useEditorStore.getState().setViewedState("cube-1", "up");

    expect(selectViewedObjectState(useEditorStore.getState(), "cube-1")?.name).toBe("Up");
  });

  it("still shows the latest saved scene through loadScene", async () => {
    const useEditorStore = await viewOnlyStore();

    useEditorStore.getState().loadScene({ entities: [entity("sphere-1", { type: "sphere" })] });

    expect(useEditorStore.getState().entities.map((e) => e.id)).toEqual(["sphere-1"]);
    expect(useEditorStore.getState().readOnlyReason).toBe("openElsewhere");
  });

  it("clears undo history on entering it, so Ctrl+Z can't step the scene back either", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [light] });
    useEditorStore.getState().addEntity("torus");

    useEditorStore.getState().setReadOnly("openElsewhere");
    useEditorStore.temporal.getState().undo();

    expect(useEditorStore.temporal.getState().pastStates).toHaveLength(0);
    expect(useEditorStore.getState().entities.map((e) => e.type)).toEqual(["directionalLight", "torus"]);
  });

  it("edits again once it's lifted, and is never persisted", async () => {
    const useEditorStore = await viewOnlyStore();

    expect(persisted().state.readOnlyReason).toBeUndefined();
    useEditorStore.getState().setReadOnly(null);
    useEditorStore.getState().addEntity("torus");

    expect(useEditorStore.getState().entities.map((e) => e.type)).toContain("torus");
  });
});

describe("store → document → cloud → store", () => {
  it("brings back exactly the scene that was saved", async () => {
    const { selectSceneContent, useEditorStore } = await loadStore();
    const store = useEditorStore.getState();
    const torusId = store.addEntity("torus");
    store.updateEntityTransform(torusId, { position: [1, 2, 3], rotation: [0, 0.5, 0] });
    store.renameEntity(torusId, "Donut");
    const groupId = store.groupEntities([torusId]);
    store.updateSceneSettings({ bgColor: "#abcdef", fogEnabled: true });
    store.updatePostProcessing({ vignette: { enabled: true, amount: 40 } });
    store.updateFrameSettings({ mode: "fixed", preset: "1080x1080", width: 1080, height: 1080 });
    store.addCameraProfile("closeup", { position: [0, 2, 3], fov: 35 });
    const stateId = store.addState(torusId);
    store.setStateValues(stateId, { position: [1, 4, 3], rotation: [0, 2 * Math.PI, 0] });

    const saved = selectSceneContent(useEditorStore.getState());
    const overTheWire = JSON.parse(JSON.stringify(toSceneDocument(saved)));

    const reopened = await loadStore();
    const parsed = parseSceneDocument(overTheWire);
    expect(parsed.ok).toBe(true);
    reopened.useEditorStore.getState().loadScene(parsed.ok ? parsed.content : null);

    // Compared as JSON carries it: JSON has no -0 (the grouping math produces some), so those come
    // back as 0, which renders identically.
    expect(reopened.selectSceneContent(reopened.useEditorStore.getState())).toEqual(JSON.parse(JSON.stringify(saved)));
    expect(reopened.useEditorStore.getState().entities.find((e) => e.id === torusId)?.parentId).toBe(groupId);
    expect(reopened.useEditorStore.getState().animation.states[stateId].targetId).toBe(torusId);
  });
});

describe("the sound button's settings", () => {
  it("change through updateSceneSettings keeping its position and every other setting, and old scenes get the default", async () => {
    const { useEditorStore, selectSceneContent } = await loadStore();
    useEditorStore.getState().loadScene(null);
    const before = useEditorStore.getState().sceneSettings;
    expect(before.audioButton).toEqual({ visible: true, position: "bottomRight" });

    useEditorStore.getState().updateSceneSettings({ audioButton: { visible: false } });
    expect(useEditorStore.getState().sceneSettings).toEqual({ ...before, audioButton: { visible: false, position: "bottomRight" } });

    const saved = JSON.parse(JSON.stringify(toSceneDocument(selectSceneContent(useEditorStore.getState()))));
    delete saved.scene.sceneSettings.audioButton;
    const old = parseSceneDocument(saved);
    useEditorStore.getState().loadScene(old.ok ? old.content : null);
    expect(useEditorStore.getState().sceneSettings.audioButton).toEqual(initialSceneDefaults.audioButton);
  });
});

describe("scroll settings", () => {
  it("change one value through updateSceneSettings, keeping every other setting, in one undo step", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene(null);
    useEditorStore.getState().updateSceneSettings({ bgColor: "#abcdef" });
    const before = useEditorStore.getState().sceneSettings;

    useEditorStore.getState().updateSceneSettings({ scroll: { length: 5 } });

    expect(useEditorStore.getState().sceneSettings).toEqual({ ...before, scroll: { length: 5, smooth: true } });
    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().sceneSettings.scroll).toEqual(initialSceneDefaults.scroll);
  });

  it("can't be changed in a view-only tab", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene(null);
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().updateSceneSettings({ scroll: { smooth: false } });

    expect(useEditorStore.getState().sceneSettings.scroll.smooth).toBe(true);
  });

  it("survive a save and a reload, and an old scene without them opens with the defaults", async () => {
    const { useEditorStore, selectSceneContent } = await loadStore();
    useEditorStore.getState().loadScene(null);
    useEditorStore.getState().updateSceneSettings({ scroll: { length: 6, smooth: false } });
    const saved = JSON.parse(JSON.stringify(toSceneDocument(selectSceneContent(useEditorStore.getState()))));

    const parsed = parseSceneDocument(saved);
    useEditorStore.getState().loadScene(parsed.ok ? parsed.content : null);
    expect(useEditorStore.getState().sceneSettings.scroll).toEqual({ length: 6, smooth: false });

    delete saved.scene.sceneSettings.scroll;
    const old = parseSceneDocument(saved);
    useEditorStore.getState().loadScene(old.ok ? old.content : null);
    expect(useEditorStore.getState().sceneSettings.scroll).toEqual(initialSceneDefaults.scroll);
  });
});

describe("the scene's Play setting (C7)", () => {
  it("changes one value through updateSceneSettings, keeping the other Play values and every other setting, in one undo step", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene(null);
    useEditorStore.getState().updateSceneSettings({ play: { mode: "softOrbit", range: 12, smoothness: 0.3, speed: 6 } });
    const before = useEditorStore.getState().sceneSettings;

    useEditorStore.getState().updateSceneSettings({ play: { mode: "orbit" } });

    expect(useEditorStore.getState().sceneSettings).toEqual({ ...before, play: { mode: "orbit", range: 12, smoothness: 0.3, speed: 6 } });
    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().sceneSettings).toEqual(before);
  });

  it("isn't set in a new scene, and can't be changed in a view-only tab", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene(null);
    expect(useEditorStore.getState().sceneSettings.play).toBeUndefined();
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().updateSceneSettings({ play: { mode: "fixed" } });

    expect(useEditorStore.getState().sceneSettings.play).toBeUndefined();
  });

  it("survives a save and a reload, and an old scene with only its camera's setting plays as before", async () => {
    const { useEditorStore, selectSceneContent } = await loadStore();
    const { resolveScenePlay, DEFAULT_PLAY_CAMERA } = await import("../viewport/PlayCamera");
    const playing = () => {
      const state = useEditorStore.getState();
      return resolveScenePlay(state.sceneSettings.play, state.cameraProfiles[state.activeProfileId].play);
    };
    useEditorStore.getState().loadScene(null);
    useEditorStore.getState().updateSceneSettings({ play: { mode: "autoRotate", speed: 40 } });
    const saved = JSON.parse(JSON.stringify(toSceneDocument(selectSceneContent(useEditorStore.getState()))));

    const parsed = parseSceneDocument(saved);
    useEditorStore.getState().loadScene(parsed.ok ? parsed.content : null);
    expect(useEditorStore.getState().sceneSettings.play).toEqual({ mode: "autoRotate", speed: 40 });
    expect(playing()).toEqual({ ...DEFAULT_PLAY_CAMERA, mode: "autoRotate", speed: 40 });

    // A scene from before C7: its Play setting is on the active camera profile.
    delete saved.scene.sceneSettings.play;
    saved.scene.cameraProfiles.personal.play = { mode: "softOrbit", range: 20 };
    const old = parseSceneDocument(saved);
    useEditorStore.getState().loadScene(old.ok ? old.content : null);
    expect(useEditorStore.getState().sceneSettings.play).toBeUndefined();
    expect(playing()).toEqual({ ...DEFAULT_PLAY_CAMERA, mode: "softOrbit", range: 20 });
  });
});

describe("object states", () => {
  // A cube at (2, 0, 0) with a child sphere, and the light.
  const storeWithCube = async () => {
    const module = await loadStore();
    module.useEditorStore.getState().loadScene({
      entities: [entity("cube-1", { position: [2, 0, 0] }), entity("sphere-1", { type: "sphere", parentId: "cube-1" }), light],
    });
    module.useEditorStore.getState().selectEntity("cube-1");
    return module;
  };

  it("adds State, then State 2, each viewed as it's added and set to nothing yet", async () => {
    const { useEditorStore, selectViewedObjectState } = await storeWithCube();

    const first = useEditorStore.getState().addState("cube-1");
    const second = useEditorStore.getState().addState("cube-1");

    const { states } = useEditorStore.getState().animation;
    expect([states[first].name, states[second].name]).toEqual(["State", "State 2"]);
    expect(states[second]).toMatchObject({ targetId: "cube-1", values: {} });
    expect(selectViewedObjectState(useEditorStore.getState(), "cube-1")?.id).toBe(second);
  });

  it("sets values in a state without sharing vectors, and resets one to Base", async () => {
    const { useEditorStore } = await storeWithCube();
    const stateId = useEditorStore.getState().addState("cube-1");
    const position: [number, number, number] = [2, 3, 0];

    useEditorStore.getState().setStateValues(stateId, { position });
    useEditorStore.getState().setStateValues(stateId, { rotation: [0, 1, 0] });
    position[1] = 99;
    expect(useEditorStore.getState().animation.states[stateId].values).toMatchObject({ position: [2, 3, 0], rotation: [0, 1, 0] });

    useEditorStore.getState().clearStateValue(stateId, "position");
    expect(useEditorStore.getState().animation.states[stateId].values).toMatchObject({ rotation: [0, 1, 0] });
    expect(useEditorStore.getState().animation.states[stateId].values.position).toBeUndefined();
  });

  it("starts a new state from the pose on screen, so later Base changes don't reach it", async () => {
    const { useEditorStore, selectViewedObjectState } = await storeWithCube();
    useEditorStore.getState().updateShownTransforms({ "cube-1": { position: [2, 5, 0] } });
    const stateId = useEditorStore.getState().addState("cube-1");
    expect(useEditorStore.getState().animation.states[stateId].values).toMatchObject({ position: [2, 5, 0] });

    useEditorStore.getState().setViewedState("cube-1", null);
    useEditorStore.getState().updateShownTransforms({ "cube-1": { position: [7, 7, 7] } });

    expect(useEditorStore.getState().animation.states[stateId].values).toMatchObject({ position: [2, 5, 0] });
    expect(useEditorStore.getState().entities.find((e) => e.id === "cube-1")?.position).toEqual([7, 7, 7]);
    expect(selectViewedObjectState(useEditorStore.getState(), "cube-1")).toBeNull();
  });

  it("starts a new state from the state shown, not from Base", async () => {
    const { useEditorStore } = await storeWithCube();
    const first = useEditorStore.getState().addState("cube-1");
    useEditorStore.getState().setStateValues(first, { scale: [3, 3, 3] });

    const second = useEditorStore.getState().addState("cube-1");

    expect(useEditorStore.getState().animation.states[second].values).toMatchObject({ scale: [3, 3, 3] });
  });

  it("renames a state, ignoring a blank name", async () => {
    const { useEditorStore } = await storeWithCube();
    const stateId = useEditorStore.getState().addState("cube-1");

    useEditorStore.getState().renameState(stateId, "  Up ");
    useEditorStore.getState().renameState(stateId, "   ");

    expect(useEditorStore.getState().animation.states[stateId].name).toBe("Up");
  });

  it("removes a state and shows the object in Base, until an undo brings the state back", async () => {
    const { useEditorStore, selectViewedObjectState } = await storeWithCube();
    const stateId = useEditorStore.getState().addState("cube-1");

    useEditorStore.getState().removeState(stateId);
    expect(useEditorStore.getState().animation.states).toEqual({});
    expect(selectViewedObjectState(useEditorStore.getState(), "cube-1")).toBeNull();

    useEditorStore.temporal.getState().undo();
    expect(selectViewedObjectState(useEditorStore.getState(), "cube-1")?.id).toBe(stateId);
  });

  it("undoes state edits", async () => {
    const { useEditorStore } = await storeWithCube();
    const stateId = useEditorStore.getState().addState("cube-1");
    const snapshot = useEditorStore.getState().animation.states[stateId].values;
    useEditorStore.getState().setStateValues(stateId, { position: [2, 3, 0] });

    useEditorStore.temporal.getState().undo();

    expect(useEditorStore.getState().animation.states[stateId].values).toEqual(snapshot);
  });

  it("keeps each object in the state it's shown in when something else is selected", async () => {
    const { useEditorStore, selectViewedObjectState } = await storeWithCube();
    const cubeState = useEditorStore.getState().addState("cube-1");
    useEditorStore.getState().selectEntity("sphere-1");
    const sphereState = useEditorStore.getState().addState("sphere-1");

    useEditorStore.getState().selectEntity(null);

    expect(selectViewedObjectState(useEditorStore.getState(), "cube-1")?.id).toBe(cubeState);
    expect(selectViewedObjectState(useEditorStore.getState(), "sphere-1")?.id).toBe(sphereState);

    useEditorStore.getState().setViewedState("cube-1", null);
    expect(selectViewedObjectState(useEditorStore.getState(), "cube-1")).toBeNull();
    expect(selectViewedObjectState(useEditorStore.getState(), "sphere-1")?.id).toBe(sphereState);
  });

  it("shows Base when the viewed state is undone away", async () => {
    const { useEditorStore, selectViewedObjectState } = await storeWithCube();
    useEditorStore.getState().addState("cube-1");

    useEditorStore.temporal.getState().undo();

    expect(selectViewedObjectState(useEditorStore.getState(), "cube-1")).toBeNull();
  });

  it("opens a scene in the states it was saved in", async () => {
    const { useEditorStore, selectViewedObjectState } = await storeWithCube();
    useEditorStore.getState().addState("cube-1");

    useEditorStore.getState().loadScene({
      entities: [entity("cube-2"), light],
      animation: { states: { big: { id: "big", targetId: "cube-2", name: "Big", order: 0, values: { scale: [2, 2, 2] } } } },
      viewedStates: { "cube-2": "big" },
    });

    expect(useEditorStore.getState().viewedStates).toEqual({ "cube-2": "big" });
    expect(selectViewedObjectState(useEditorStore.getState(), "cube-2")?.name).toBe("Big");

    useEditorStore.getState().loadScene({ entities: [light] });
    expect(useEditorStore.getState()).toMatchObject({ viewedStates: {}, animation: { states: {}, events: {} } });
  });

  it("sends transform edits to the state each object is shown in, or to Base, in one undo step", async () => {
    const { useEditorStore } = await storeWithCube();
    const stateId = useEditorStore.getState().addState("cube-1");
    const stepsBefore = useEditorStore.temporal.getState().pastStates.length;

    useEditorStore.getState().updateShownTransforms({ "cube-1": { position: [2, 5, 0] }, "sphere-1": { scale: [3, 3, 3] } });

    const state = useEditorStore.getState();
    expect(state.animation.states[stateId].values).toMatchObject({ position: [2, 5, 0] });
    expect(state.entities.find((e) => e.id === "cube-1")?.position).toEqual([2, 0, 0]);
    expect(state.entities.find((e) => e.id === "sphere-1")?.scale).toEqual([3, 3, 3]);
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(stepsBefore + 1);
  });

  it("removes an object's states, and its children's, with it; one undo brings them all back", async () => {
    const { useEditorStore } = await storeWithCube();
    const cubeState = useEditorStore.getState().addState("cube-1");
    const sphereState = useEditorStore.getState().addState("sphere-1");

    useEditorStore.getState().removeEntity(["cube-1"]);
    expect(useEditorStore.getState().animation.states).toEqual({});

    useEditorStore.temporal.getState().undo();
    expect(Object.keys(useEditorStore.getState().animation.states).sort()).toEqual([cubeState, sphereState].sort());
    expect(useEditorStore.getState().entities.map((e) => e.id)).toContain("cube-1");
  });

  it("gives a duplicate its own copy of the states, moved with it and shown the same way", async () => {
    const { useEditorStore, selectViewedObjectState } = await storeWithCube();
    const stateId = useEditorStore.getState().addState("cube-1");
    useEditorStore.getState().setStateValues(stateId, { position: [2, 3, 0] });

    useEditorStore.getState().duplicateEntity(["cube-1"]);

    const copyId = useEditorStore.getState().selectedEntityIds[0];
    const copies = Object.values(useEditorStore.getState().animation.states).filter((state) => state.targetId === copyId);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ name: "State", values: { position: [2.5, 3, 0.5] } });
    expect(copies[0].id).not.toBe(stateId);
    expect(selectViewedObjectState(useEditorStore.getState(), copyId)?.id).toBe(copies[0].id);
  });

  it("keeps a state in place when its object is grouped and ungrouped", async () => {
    const { useEditorStore } = await storeWithCube();
    const stateId = useEditorStore.getState().addState("cube-1");
    useEditorStore.getState().setStateValues(stateId, { position: [2, 3, 0] });

    const groupId = useEditorStore.getState().groupEntities(["cube-1"]);
    // The group sits at the cube, so the cube is at its origin and the state 3 above it.
    expect(useEditorStore.getState().animation.states[stateId].values.position).toEqual([0, 3, 0]);

    useEditorStore.getState().ungroupEntity(groupId);
    expect(useEditorStore.getState().animation.states[stateId].values.position).toEqual([2, 3, 0]);
  });

  it("drops a group's own states when it's ungrouped", async () => {
    const { useEditorStore } = await storeWithCube();
    const groupId = useEditorStore.getState().groupEntities(["cube-1"]);
    useEditorStore.getState().addState(groupId);

    useEditorStore.getState().ungroupEntity(groupId);

    expect(useEditorStore.getState().animation.states).toEqual({});
  });
});

describe("events", () => {
  // A cube at (2, 0, 0) with a child sphere, a separate button cube, and the light; the cube has a State.
  const storeWithCube = async () => {
    const module = await loadStore();
    module.useEditorStore.getState().loadScene({
      entities: [
        entity("cube-1", { position: [2, 0, 0] }),
        entity("sphere-1", { type: "sphere", parentId: "cube-1" }),
        entity("button-1"),
        light,
      ],
    });
    const stateId = module.useEditorStore.getState().addState("cube-1");
    return { ...module, stateId };
  };

  it("adds an event with a transition from Base to the object's state, undoably", async () => {
    const { useEditorStore, stateId } = await storeWithCube();

    const eventId = useEditorStore.getState().addEvent("cube-1", "start");

    expect(useEditorStore.getState().animation.events[eventId]).toMatchObject({
      ownerId: "cube-1",
      trigger: "start",
      actions: [{ type: "transition", targetId: "cube-1", from: "base", steps: [{ to: stateId }] }],
    });
    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().animation.events).toEqual({});
  });

  it("puts a Sound action's audio among the saved document's assets, as autosave and opening a scene read them", async () => {
    const { useEditorStore, selectSceneContent } = await storeWithCube();
    const audio = "d".repeat(64);
    const eventId = useEditorStore.getState().addEvent("cube-1", "mouseDown");
    const sound = { id: "s1", type: "sound" as const, assetId: audio, name: "chime.ogg", volume: 0.8, loop: false, mode: "play" as const };
    useEditorStore.getState().updateEvent(eventId, { actions: [sound] });

    const document = toSceneDocument(selectSceneContent(useEditorStore.getState()));
    expect(collectAssetRefs(document.scene)).toEqual([{ id: audio, kind: "audio" }]);
    expect(collectAssetRefs(selectSceneContent(useEditorStore.getState()))).toEqual([{ id: audio, kind: "audio" }]);
  });

  it("doesn't add an event to an object that isn't there", async () => {
    const { useEditorStore } = await storeWithCube();

    expect(useEditorStore.getState().addEvent("deleted", "start")).toBe("");
    expect(useEditorStore.getState().animation.events).toEqual({});
  });

  it("changes the trigger and replaces the actions without sharing them, one undo step each", async () => {
    const { useEditorStore } = await storeWithCube();
    const eventId = useEditorStore.getState().addEvent("cube-1", "start");
    const actions = transitionsOf(useEditorStore.getState().animation.events[eventId].actions).map((action) => ({
      ...action,
      loop: "infinite" as const,
      steps: action.steps.map((step) => ({ ...step, duration: 2 })),
    }));

    useEditorStore.getState().updateEvent(eventId, { trigger: "mouseDown" });
    useEditorStore.getState().updateEvent(eventId, { actions });
    actions[0].steps[0].duration = 99;

    expect(useEditorStore.getState().animation.events[eventId]).toMatchObject({
      trigger: "mouseDown",
      actions: [{ loop: "infinite", steps: [{ duration: 2 }] }],
    });
    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().animation.events[eventId]).toMatchObject({ trigger: "mouseDown", actions: [{ loop: 0 }] });
  });

  it("takes item B's triggers, and keeps such an event through a save and a reload", async () => {
    const { useEditorStore, selectSceneContent } = await storeWithCube();
    const hover = useEditorStore.getState().addEvent("cube-1", "mouseHover");
    const other = useEditorStore.getState().addEvent("cube-1", "scroll");
    useEditorStore.getState().updateEvent(other, { trigger: "mouseUp" });
    expect(Object.values(useEditorStore.getState().animation.events).map((event) => event.trigger)).toEqual(["mouseHover", "mouseUp"]);

    const saved = JSON.parse(JSON.stringify(toSceneDocument(selectSceneContent(useEditorStore.getState()))));
    const parsed = parseSceneDocument(saved);
    useEditorStore.getState().loadScene(null);
    useEditorStore.getState().loadScene(parsed.ok ? parsed.content : null);

    expect(saved.schemaVersion).toBe(CURRENT_SCENE_SCHEMA_VERSION);
    expect(Object.keys(useEditorStore.getState().animation.events)).toEqual([hover, other]);
    expect(useEditorStore.getState().animation.events[other].trigger).toBe("mouseUp");
  });

  it("sets a key event's key, one undo step per key, and keeps it through a save and a reload", async () => {
    const { useEditorStore, selectSceneContent } = await storeWithCube();
    const eventId = useEditorStore.getState().addEvent("cube-1", "keyDown");
    expect(useEditorStore.getState().animation.events[eventId].key).toBeUndefined();

    useEditorStore.getState().updateEvent(eventId, { key: "Space" });
    useEditorStore.getState().updateEvent(eventId, { key: "KeyW" });
    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().animation.events[eventId].key).toBe("Space");

    const parsed = parseSceneDocument(JSON.parse(JSON.stringify(toSceneDocument(selectSceneContent(useEditorStore.getState())))));
    useEditorStore.getState().loadScene(null);
    useEditorStore.getState().loadScene(parsed.ok ? parsed.content : null);
    expect(useEditorStore.getState().animation.events[eventId]).toMatchObject({ trigger: "keyDown", key: "Space" });
  });

  it("removes an event", async () => {
    const { useEditorStore } = await storeWithCube();
    const eventId = useEditorStore.getState().addEvent("cube-1", "start");

    useEditorStore.getState().removeEvent(eventId);

    expect(useEditorStore.getState().animation.events).toEqual({});
  });

  it("can't change events in a view-only tab", async () => {
    const { useEditorStore } = await storeWithCube();
    const eventId = useEditorStore.getState().addEvent("cube-1", "start");
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().addEvent("cube-1", "mouseDown");
    useEditorStore.getState().updateEvent(eventId, { trigger: "mouseDown" });
    useEditorStore.getState().removeEvent(eventId);

    expect(Object.values(useEditorStore.getState().animation.events)).toMatchObject([{ id: eventId, trigger: "start" }]);
  });

  it("removes a deleted object's events and other objects' actions that move it; one undo brings it all back", async () => {
    const { useEditorStore } = await storeWithCube();
    const own = useEditorStore.getState().addEvent("sphere-1", "start");
    const click = useEditorStore.getState().addEvent("button-1", "mouseDown");
    const clickActions = transitionsOf(useEditorStore.getState().animation.events[click].actions);
    useEditorStore.getState().updateEvent(click, { actions: [{ ...clickActions[0], targetId: "sphere-1" }, clickActions[0]] });

    // Deleting the cube deletes its child sphere too.
    useEditorStore.getState().removeEntity(["cube-1"]);
    const { events } = useEditorStore.getState().animation;
    expect(Object.keys(events)).toEqual([click]);
    expect(transitionsOf(events[click].actions).map((action) => action.targetId)).toEqual(["button-1"]);

    useEditorStore.temporal.getState().undo();
    const restored = useEditorStore.getState().animation.events;
    expect(Object.keys(restored).sort()).toEqual([own, click].sort());
    expect(transitionsOf(restored[click].actions).map((action) => action.targetId)).toEqual(["sphere-1", "button-1"]);
  });

  it("gives a duplicate copies of the events, moving the copy through its own states", async () => {
    const { useEditorStore, stateId } = await storeWithCube();
    const eventId = useEditorStore.getState().addEvent("cube-1", "start");

    useEditorStore.getState().duplicateEntity(["cube-1"]);

    const copyId = useEditorStore.getState().selectedEntityIds[0];
    const { states, events } = useEditorStore.getState().animation;
    const copiedState = Object.values(states).find((state) => state.targetId === copyId)!;
    const copies = Object.values(events).filter((event) => event.ownerId === copyId);
    expect(copies).toHaveLength(1);
    expect(copies[0].id).not.toBe(eventId);
    expect(copies[0].actions[0]).toMatchObject({ targetId: copyId, from: "base", steps: [{ to: copiedState.id }] });
    expect(events[eventId].actions[0]).toMatchObject({ targetId: "cube-1", steps: [{ to: stateId }] });
  });

  it("drops a group's own events when it's ungrouped", async () => {
    const { useEditorStore } = await storeWithCube();
    const groupId = useEditorStore.getState().groupEntities(["button-1"]);
    useEditorStore.getState().addEvent(groupId, "start");
    const keep = useEditorStore.getState().addEvent("cube-1", "start");

    useEditorStore.getState().ungroupEntity(groupId);

    expect(Object.keys(useEditorStore.getState().animation.events)).toEqual([keep]);
  });

  it("previews an action in a view-only tab without an undo step, until Play or another scene", async () => {
    const { useEditorStore } = await storeWithCube();
    const eventId = useEditorStore.getState().addEvent("cube-1", "start");
    const actionId = useEditorStore.getState().animation.events[eventId].actions[0].id;
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().setPreviewingAction(actionId);
    expect(useEditorStore.getState().previewingActionId).toBe(actionId);
    expect(useEditorStore.temporal.getState().pastStates).toHaveLength(0);

    useEditorStore.getState().setPreviewMode(true);
    expect(useEditorStore.getState().previewingActionId).toBeNull();

    useEditorStore.getState().setPreviewingAction(actionId);
    useEditorStore.getState().loadScene(null);
    expect(useEditorStore.getState().previewingActionId).toBeNull();
  });

  it("keeps events through save and reload", async () => {
    const { useEditorStore, selectSceneContent } = await storeWithCube();
    useEditorStore.getState().addEvent("cube-1", "mouseDown");
    const saved = parseSceneDocument(JSON.parse(JSON.stringify(toSceneDocument(selectSceneContent(useEditorStore.getState())))));
    const events = useEditorStore.getState().animation.events;

    useEditorStore.getState().loadScene(null);
    expect(useEditorStore.getState().animation.events).toEqual({});
    useEditorStore.getState().loadScene(saved.ok ? saved.content : null);
    expect(useEditorStore.getState().animation.events).toEqual(events);
  });
});

describe("paths", () => {
  const storeWithPath = async () => {
    const module = await loadStore();
    module.useEditorStore.getState().loadScene({ entities: [light] });
    const pathId = module.useEditorStore.getState().addEntity("path");
    return { ...module, pathId, path: () => module.useEditorStore.getState().entities.find((e) => e.id === pathId)! };
  };

  it("adds a sample path, drawn in full with round caps and the default material", async () => {
    const { path } = await storeWithPath();

    expect(path()).toMatchObject({ type: "path", name: "Path", trimStart: 0, trimEnd: 1, stroke: { radius: 0.12, caps: "round" } });
    expect(path().path?.points).toHaveLength(3);
    expect(path().materialLayers?.map((layer) => layer.type)).toEqual(["lighting", "color"]);
  });

  it("changes the stroke in one undo step each, ignoring a radius that draws nothing", async () => {
    const { useEditorStore, pathId, path } = await storeWithPath();
    const stepsBefore = useEditorStore.temporal.getState().pastStates.length;

    useEditorStore.getState().updatePathStrokes([pathId], { radius: 0.3 });
    useEditorStore.getState().updatePathStrokes([pathId], { caps: "flat" });
    useEditorStore.getState().updatePathStrokes([pathId], { radius: 0 });
    useEditorStore.getState().updatePathStrokes([pathId], { radius: Number.NaN });
    expect(path().stroke).toEqual({ radius: 0.3, caps: "flat" });

    useEditorStore.temporal.getState().undo();
    expect(path().stroke).toEqual({ radius: 0.3, caps: "round" });
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(stepsBefore + 1);
  });

  it("changes the stroke of several paths in one undo step, and of nothing else", async () => {
    const { useEditorStore, pathId, path } = await storeWithPath();
    const otherId = useEditorStore.getState().addEntity("path");
    const other = () => useEditorStore.getState().entities.find((e) => e.id === otherId)!;
    const stepsBefore = useEditorStore.temporal.getState().pastStates.length;

    useEditorStore.getState().updatePathStrokes([pathId, otherId, "directional-light-1"], { radius: 0.05 });

    expect([path().stroke, other().stroke]).toEqual([
      { radius: 0.05, caps: "round" },
      { radius: 0.05, caps: "round" },
    ]);
    expect(useEditorStore.getState().entities.find((e) => e.id === "directional-light-1")!.stroke).toBeUndefined();
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(stepsBefore + 1);

    const before = useEditorStore.getState().entities;
    useEditorStore.getState().updatePathStrokes(["directional-light-1"], { radius: 0.2 });
    expect(useEditorStore.getState().entities).toBe(before);
  });

  it("can't change a path's stroke or trim in a view-only tab", async () => {
    const { useEditorStore, pathId, path } = await storeWithPath();
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().updatePathStrokes([pathId], { radius: 0.3 });
    useEditorStore.getState().updateShownTransforms({ [pathId]: { trimEnd: 0.5 } });

    expect(path()).toMatchObject({ stroke: { radius: 0.12 }, trimEnd: 1 });
  });

  it("sends a trim edit to the state the path is shown in, or to Base", async () => {
    const { useEditorStore, pathId, path } = await storeWithPath();

    useEditorStore.getState().updateShownTransforms({ [pathId]: { trimStart: 0.25 } });
    const hiddenId = useEditorStore.getState().addState(pathId);
    useEditorStore.getState().updateShownTransforms({ [pathId]: { trimEnd: 0 } });

    expect(path()).toMatchObject({ trimStart: 0.25, trimEnd: 1 });
    expect(useEditorStore.getState().animation.states[hiddenId].values).toMatchObject({ trimStart: 0.25, trimEnd: 0 });
  });

  it("gives a duplicate its own copy of the path", async () => {
    const { useEditorStore, pathId, path } = await storeWithPath();

    useEditorStore.getState().duplicateEntity([pathId]);
    const copy = useEditorStore.getState().entities.find((e) => e.id === useEditorStore.getState().selectedEntityIds[0])!;

    expect(copy.path).toEqual(path().path);
    expect(copy.path!.points[0].position).not.toBe(path().path!.points[0].position);
    expect(copy.stroke).not.toBe(path().stroke);
  });

  it("adds a drawn shape at its origin and turn, flat, filled from both sides, selected, in one undo step", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [light] });
    const corner = (position: [number, number, number]): PathPoint => ({ position, handleIn: [0, 0, 0], handleOut: [0, 0, 0], mode: "corner" });
    const drawn: PathData = { points: [corner([0, 0, 0]), corner([1, 1, 0]), corner([1, 0, 0.001])], closed: false };

    const shapeId = useEditorStore.getState().addShape([0, 1, 2], [0, Math.PI / 2, 0], drawn);
    const added = useEditorStore.getState().entities.find((e) => e.id === shapeId)!;

    expect(added).toMatchObject({ type: "shape", name: "Shape", position: [0, 1, 2], rotation: [0, Math.PI / 2, 0] });
    expect(added.shape!.regions).toHaveLength(1);
    expect(added.shape!.regions[0].holes).toEqual([]);
    expect(added.shape!.regions[0].outline.points.map((point) => point.position)).toEqual([
      [0, 0, 0],
      [1, 1, 0],
      [1, 0, 0], // flat: Z dropped
    ]);
    expect(added.shape!.regions[0].outline.points[1].position).not.toBe(drawn.points[1].position);
    expect(added.materialLayers![0]).toMatchObject({ type: "lighting", doubleSided: true });
    expect(useEditorStore.getState().selectedEntityIds).toEqual([shapeId]);
    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().entities.some((e) => e.id === shapeId)).toBe(false);
  });

  it("adds a drawn path at its origin, selected, in one undo step", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [light] });
    const corner = (position: [number, number, number]): PathPoint => ({ position, handleIn: [0, 0, 0], handleOut: [0, 0, 0], mode: "corner" });
    const drawn: PathData = { points: [corner([0, 0, 0]), corner([1, 1, 0])], closed: false };

    const pathId = useEditorStore.getState().addPath([0, 1, 2], drawn);
    const added = useEditorStore.getState().entities.find((e) => e.id === pathId)!;

    expect(added).toMatchObject({ type: "path", position: [0, 1, 2], path: drawn, trimStart: 0, trimEnd: 1 });
    expect(added.path!.points[1].position).not.toBe(drawn.points[1].position);
    expect(useEditorStore.getState().selectedEntityIds).toEqual([pathId]);
    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().entities.some((e) => e.id === pathId)).toBe(false);
  });

  it("moves a path's or shape's origin to its middle without moving it", async () => {
    const { useEditorStore } = await loadStore();
    const corner = (position: [number, number, number]): PathPoint => ({ position, handleIn: [0, 0, 0], handleOut: [0, 0, 0], mode: "corner" });
    const drawn: PathData = { points: [corner([1, 1, 0]), corner([3, 2, 0]), corner([3, 1, 0])], closed: false };
    // The shape is turned a quarter about Y and twice as big, so its centre turns and grows with it.
    useEditorStore.getState().loadScene({
      entities: [
        light,
        entity("path-1", { type: "path", position: [0, 1, 2], path: drawn }),
        entity("shape-1", { type: "shape", position: [0, 1, 2], rotation: [0, Math.PI / 2, 0], scale: [2, 2, 2], shape: { regions: [{ outline: { ...drawn, closed: true }, holes: [] }] } }),
      ],
    });
    const find = (id: string) => useEditorStore.getState().entities.find((e) => e.id === id)!;
    const worldPoints = (id: string) => {
      const { position, rotation, scale, path, shape } = find(id);
      const matrix = new THREE.Matrix4().compose(
        new THREE.Vector3(...position),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation, "XYZ")),
        new THREE.Vector3(...scale),
      );
      return (path ?? shape!.regions[0].outline).points.map((point) => new THREE.Vector3(...point.position).applyMatrix4(matrix));
    };
    const before = { path: worldPoints("path-1"), shape: worldPoints("shape-1") };

    useEditorStore.getState().centerOrigin("path-1");
    useEditorStore.getState().centerOrigin("shape-1");

    expect(find("path-1").position).toEqual([2, 2.5, 2]);
    expect(find("path-1").path!.points.map((point) => point.position)).toEqual([
      [-1, -0.5, 0],
      [1, 0.5, 0],
      [1, -0.5, 0],
    ]);
    // The centre (2, 1.5, 0), doubled and turned: Z = -4.
    find("shape-1").position.forEach((value, i) => expect(value).toBeCloseTo([0, 4, -2][i], 6));
    worldPoints("path-1").forEach((point, i) => expect(point.distanceTo(before.path[i])).toBeLessThan(1e-9));
    worldPoints("shape-1").forEach((point, i) => expect(point.distanceTo(before.shape[i])).toBeLessThan(1e-9));

    const entities = useEditorStore.getState().entities;
    useEditorStore.getState().centerOrigin("directional-light-1");
    expect(useEditorStore.getState().entities).toBe(entities);
  });

  it("replaces a path's points in one undo step, for every state", async () => {
    const { useEditorStore, pathId, path } = await storeWithPath();
    const before = path().path!;
    useEditorStore.getState().addState(pathId);
    const edited = { ...before, closed: true };

    useEditorStore.getState().updatePath(pathId, edited);
    useEditorStore.getState().updatePath("directional-light-1", edited);

    expect(path().path).toEqual(edited);
    expect(path().path).not.toBe(edited);
    expect(useEditorStore.getState().entities.find((e) => e.id === "directional-light-1")!.path).toBeUndefined();
    useEditorStore.temporal.getState().undo();
    expect(path().path).toBe(before);
  });

  it("can't draw a shape or edit a path's points in a view-only tab", async () => {
    const { useEditorStore, pathId, path } = await storeWithPath();
    const before = useEditorStore.getState().entities;
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().addShape([0, 0, 0], [0, 0, 0], path().path!);
    useEditorStore.getState().addPath([0, 0, 0], path().path!);
    useEditorStore.getState().updatePath(pathId, { ...path().path!, closed: true });

    expect(useEditorStore.getState().entities).toBe(before);
  });

  describe("imported from an SVG", () => {
    const corner = (position: [number, number, number]): PathPoint => ({ position, handleIn: [0, 0, 0], handleOut: [0, 0, 0], mode: "corner" });
    const imported = (x: number): ImportedPath => ({
      kind: "path",
      position: [x, 0, 0],
      path: { points: [corner([0, -1, 0]), corner([0, 1, 0])], closed: false },
      stroke: { radius: 0.05, caps: "round" },
    });
    const storeWithLight = async () => {
      const module = await loadStore();
      module.useEditorStore.getState().loadScene({ entities: [light] });
      return module;
    };

    it("adds a single path named after the file, selected, with its own copy of the points", async () => {
      const { useEditorStore } = await storeWithLight();
      const source = imported(1);

      const id = useEditorStore.getState().addImportedSvg("hello", [source]);
      const added = useEditorStore.getState().entities.find((e) => e.id === id)!;

      expect(useEditorStore.getState().entities).toHaveLength(2);
      expect(added).toMatchObject({ type: "path", name: "hello", position: [1, 0, 0], path: source.path, stroke: source.stroke, trimEnd: 1 });
      expect(added.parentId ?? null).toBeNull();
      expect(added.path!.points[0].position).not.toBe(source.path.points[0].position);
      expect(added.stroke).not.toBe(source.stroke);
      expect(useEditorStore.getState().selectedEntityIds).toEqual([id]);
    });

    it("puts several paths in a group named after the file, all in one undo step", async () => {
      const { useEditorStore } = await storeWithLight();
      const stepsBefore = useEditorStore.temporal.getState().pastStates.length;

      const groupId = useEditorStore.getState().addImportedSvg("hello", [imported(-1), imported(0), imported(1)]);
      const entities = useEditorStore.getState().entities;
      const children = entities.filter((e) => e.parentId === groupId);

      expect(entities.find((e) => e.id === groupId)).toMatchObject({ type: "group", name: "hello", position: [0, 0, 0] });
      expect(children.map((e) => [e.type, e.name, e.position[0]])).toEqual([
        ["path", "Path 1", -1],
        ["path", "Path 2", 0],
        ["path", "Path 3", 1],
      ]);
      expect(useEditorStore.getState().selectedEntityIds).toEqual([groupId]);
      expect(useEditorStore.temporal.getState().pastStates.length).toBe(stepsBefore + 1);

      useEditorStore.temporal.getState().undo();
      expect(useEditorStore.getState().entities.map((e) => e.id)).toEqual(["directional-light-1"]);
    });

    it("adds a filled shape in its fill colour, shown from both sides, numbered apart from the paths", async () => {
      const { useEditorStore } = await storeWithLight();
      const square = { points: [corner([-1, -1, 0]), corner([1, -1, 0]), corner([1, 1, 0])], closed: true };
      const shape: ImportedSvgItem = { kind: "shape", position: [2, 0, 0], shape: { regions: [{ outline: square, holes: [] }] }, color: "#123456" };

      const groupId = useEditorStore.getState().addImportedSvg("hello", [shape, imported(0), shape]);
      const children = useEditorStore.getState().entities.filter((e) => e.parentId === groupId);

      expect(children.map((e) => [e.type, e.name])).toEqual([
        ["shape", "Shape 1"],
        ["path", "Path 1"],
        ["shape", "Shape 2"],
      ]);
      expect(children[0]).toMatchObject({ position: [2, 0, 0], shape: { regions: [{ outline: square, holes: [] }] } });
      expect(children[0].shape!.regions[0].outline.points[0].position).not.toBe(square.points[0].position);
      expect(children[0].materialLayers).toEqual([
        expect.objectContaining({ type: "lighting", doubleSided: true }),
        expect.objectContaining({ type: "color", color: "#123456" }),
      ]);
      expect(children[0].stroke).toBeUndefined();
    });

    it("puts the pen down", async () => {
      const { useEditorStore } = await storeWithLight();
      useEditorStore.getState().setPenTool({ mode: "draw", pathId: null, selectedPoints: [] });

      useEditorStore.getState().addImportedSvg("hello", [imported(0)]);

      expect(useEditorStore.getState().penTool).toBeNull();
    });

    it("adds nothing when there are no paths, or in a view-only tab", async () => {
      const { useEditorStore } = await storeWithLight();
      const before = useEditorStore.getState().entities;

      expect(useEditorStore.getState().addImportedSvg("empty", [])).toBe("");
      useEditorStore.getState().setReadOnly("openElsewhere");
      useEditorStore.getState().addImportedSvg("hello", [imported(0), imported(1)]);

      expect(useEditorStore.getState().entities).toBe(before);
    });
  });

  it("keeps a path and its Hidden state through save and reload", async () => {
    const { useEditorStore, selectSceneContent, pathId } = await storeWithPath();
    const hiddenId = useEditorStore.getState().addState(pathId);
    useEditorStore.getState().setStateValues(hiddenId, { trimEnd: 0 });
    const content = selectSceneContent(useEditorStore.getState());
    const saved = parseSceneDocument(JSON.parse(JSON.stringify(toSceneDocument(content))));

    useEditorStore.getState().loadScene(null);
    useEditorStore.getState().loadScene(saved.ok ? saved.content : null);

    expect(useEditorStore.getState().entities).toEqual(content.entities);
    expect(useEditorStore.getState().animation.states[hiddenId].values).toMatchObject({ trimEnd: 0 });
  });
});

describe("shapes", () => {
  const corner = (x: number, y: number): PathPoint => ({ position: [x, y, 0], handleIn: [0, 0, 0], handleOut: [0, 0, 0], mode: "corner" });
  const rectangle = (x0: number, y0: number, x1: number, y1: number): PathData => ({
    points: [corner(x0, y0), corner(x1, y0), corner(x1, y1), corner(x0, y1)],
    closed: true,
  });
  // A bar 4 long and 0.4 thick, and two bars apart: one stroke, and two.
  const bar: ShapeData = { regions: [{ outline: rectangle(-2, -0.2, 2, 0.2), holes: [] }] };
  const twoBars: ShapeData = {
    regions: [
      { outline: rectangle(-3, -0.1, -1, 0.1), holes: [] },
      { outline: rectangle(1, -0.1, 3, 0.1), holes: [] },
    ],
  };
  const group = entity("group-1", { type: "group", name: "hello" });
  const shape = (id: string, data: ShapeData, overrides: Partial<Entity> = {}) =>
    entity(id, {
      type: "shape",
      name: id,
      parentId: "group-1",
      position: [1, 2, 0],
      shape: data,
      extrusion: 0.2,
      materialLayers: [{ id: `${id}-color`, type: "color", enabled: true, opacity: 1, blendMode: "normal", color: "#123456" }],
      ...overrides,
    });
  const storeWithShapes = async () => {
    const module = await loadStore();
    module.useEditorStore.getState().loadScene({ entities: [light, group, shape("bar", bar), shape("two", twoBars), entity("cube-1")] });
    return module;
  };

  it("turns a shape into a path along its middle in place, keeping its ID, place and material", async () => {
    const { useEditorStore } = await storeWithShapes();
    const stateId = useEditorStore.getState().addState("bar");

    expect(useEditorStore.getState().convertShapesToPaths(["bar"])).toBe(1);
    const converted = useEditorStore.getState().entities.find((e) => e.id === "bar")!;

    expect(converted).toMatchObject({ type: "path", name: "bar", parentId: "group-1", position: [1, 2, 0], trimStart: 0, trimEnd: 1 });
    expect(converted.stroke!.radius).toBeCloseTo(0.2, 2);
    expect(converted.stroke!.caps).toBe("round");
    expect(converted.materialLayers![0]).toMatchObject({ color: "#123456" });
    expect(converted.shape).toBeUndefined();
    expect(converted.extrusion).toBeUndefined();
    converted.path!.points.forEach(({ position }) => expect(Math.abs(position[1])).toBeLessThan(0.02));
    // Its states stay with it.
    expect(useEditorStore.getState().animation.states[stateId].targetId).toBe("bar");
  });

  it("converts the shapes in a selected group, adding a shape's other strokes next to it, in one undo step", async () => {
    const { useEditorStore } = await storeWithShapes();
    const before = useEditorStore.getState().entities;
    const steps = useEditorStore.temporal.getState().pastStates.length;

    expect(useEditorStore.getState().convertShapesToPaths(["group-1"])).toBe(2);
    const entities = useEditorStore.getState().entities;

    expect(entities.map((e) => [e.type, e.name])).toEqual([
      ["directionalLight", "Directional Light"],
      ["group", "hello"],
      ["path", "bar"],
      ["path", "two"],
      ["path", "two (2)"],
      ["cube", "Cube"],
    ]);
    const [first, second] = entities.filter((e) => e.name.startsWith("two"));
    expect(second).toMatchObject({ parentId: "group-1", position: [1, 2, 0], stroke: first.stroke });
    expect(second.id).not.toBe("two");
    expect(second.materialLayers![0]).toMatchObject({ color: "#123456" });
    expect(second.materialLayers![0].id).not.toBe(first.materialLayers![0].id);
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(steps + 1);

    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().entities).toEqual(before);
  });

  it("converts nothing that isn't a shape, or in a view-only tab", async () => {
    const { useEditorStore } = await storeWithShapes();
    const before = useEditorStore.getState().entities;

    expect(useEditorStore.getState().convertShapesToPaths(["cube-1"])).toBe(0);
    useEditorStore.getState().setReadOnly("openElsewhere");
    expect(useEditorStore.getState().convertShapesToPaths(["bar"])).toBe(0);
    expect(useEditorStore.getState().entities).toBe(before);
  });

  it("sets the extrusion and bevel of several shapes in one undo step", async () => {
    const { useEditorStore } = await storeWithShapes();
    const steps = useEditorStore.temporal.getState().pastStates.length;

    useEditorStore.getState().updateShapeSolids(["bar", "two", "cube-1"], { extrusion: 0.5, bevel: 0.02 });
    const byId = (id: string) => useEditorStore.getState().entities.find((e) => e.id === id)!;

    expect([byId("bar").extrusion, byId("bar").bevel, byId("two").extrusion]).toEqual([0.5, 0.02, 0.5]);
    expect(byId("cube-1").extrusion).toBeUndefined();
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(steps + 1);

    useEditorStore.getState().updateShapeSolids(["bar"], { extrusion: -1 });
    expect(byId("bar").extrusion).toBe(0.5);
  });

  it("replaces a shape's outlines flat, for the pen tool", async () => {
    const { useEditorStore } = await storeWithShapes();
    const lifted: ShapeData = {
      regions: [{ outline: { ...rectangle(0, 0, 1, 1), points: rectangle(0, 0, 1, 1).points.map((p) => ({ ...p, position: [p.position[0], p.position[1], 0.5] as [number, number, number] })) }, holes: [] }],
    };

    useEditorStore.getState().updateShape("bar", lifted);
    useEditorStore.getState().updateShape("cube-1", lifted);
    const byId = (id: string) => useEditorStore.getState().entities.find((e) => e.id === id)!;

    expect(byId("bar").shape).toEqual({ regions: [{ outline: rectangle(0, 0, 1, 1), holes: [] }] });
    expect(byId("cube-1").shape).toBeUndefined();
    expect(lifted.regions[0].outline.points[0].position[2]).toBe(0.5);
  });

  it("keeps a shape through save and reload", async () => {
    const { useEditorStore, selectSceneContent } = await storeWithShapes();
    const saved = parseSceneDocument(JSON.parse(JSON.stringify(toSceneDocument(selectSceneContent(useEditorStore.getState())))));

    useEditorStore.getState().loadScene(saved.ok ? saved.content : null);
    const reloaded = useEditorStore.getState().entities.find((e) => e.id === "bar")!;

    expect(reloaded).toMatchObject({ type: "shape", shape: bar, extrusion: 0.2 });
    expect(reloaded.shape).not.toBe(bar);
  });
});

describe("the Play camera setting", () => {
  it("is saved with the scene's camera, a copy of its own, and isn't undoable", async () => {
    const { useEditorStore, selectSceneContent } = await loadStore();
    const play = { mode: "softOrbit" as const, range: 12 };
    useEditorStore.getState().updateProfileData("personal", { play });
    play.range = 40;
    const content = selectSceneContent(useEditorStore.getState());
    const saved = parseSceneDocument(JSON.parse(JSON.stringify(toSceneDocument(content))));

    expect(useEditorStore.getState().cameraProfiles.personal.play).toEqual({ mode: "softOrbit", range: 12 });
    expect(useEditorStore.temporal.getState().pastStates).toHaveLength(0);

    useEditorStore.getState().loadScene(null);
    expect(useEditorStore.getState().cameraProfiles.personal.play).toBeUndefined();
    useEditorStore.getState().loadScene(saved.ok ? saved.content : null);
    const reloaded = useEditorStore.getState().cameraProfiles.personal.play;
    expect(reloaded).toEqual({ mode: "softOrbit", range: 12 });
    expect(reloaded).not.toBe(saved.ok && saved.content.cameraProfiles!.personal.play);
  });
});

describe("planes", () => {
  it("adds an unlit 1×1 plane at the origin, selected, shown from both sides", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [light] });

    const id = useEditorStore.getState().addEntity("plane");
    const added = useEditorStore.getState().entities.find((e) => e.id === id)!;

    expect(added).toMatchObject({ type: "plane", name: "Plane", position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    expect(added.materialLayers).toEqual([
      expect.objectContaining({ type: "lighting", model: "none", doubleSided: true }),
      expect.objectContaining({ type: "color", color: "#B39DFF", opacity: 1 }),
    ]);
    expect(useEditorStore.getState().selectedEntityIds).toEqual([id]);
  });

  it("keeps a plane through save and reload", async () => {
    const { useEditorStore, selectSceneContent } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [light] });
    const id = useEditorStore.getState().addEntity("plane");
    useEditorStore.getState().updateEntityTransform(id, { rotation: [-Math.PI / 2, 0, 0], scale: [4, 4, 1] });
    useEditorStore.getState().addMaterialLayer(id, "depth");
    const content = selectSceneContent(useEditorStore.getState());
    const saved = parseSceneDocument(JSON.parse(JSON.stringify(toSceneDocument(content))));

    useEditorStore.getState().loadScene(null);
    useEditorStore.getState().loadScene(saved.ok ? saved.content : null);

    expect(useEditorStore.getState().entities).toEqual(content.entities);
  });
});

describe("image planes", () => {
  const hash = "a".repeat(64);
  const storeWithLight = async () => {
    const module = await loadStore();
    module.useEditorStore.getState().loadScene({ entities: [light] });
    return module;
  };

  it("adds a plane named after the file, selected, showing the picture unlit from both sides", async () => {
    const { useEditorStore } = await storeWithLight();

    const id = useEditorStore.getState().addImagePlane("photo", hash, 1.5, false);
    const added = useEditorStore.getState().entities.find((e) => e.id === id)!;

    expect(added).toMatchObject({ type: "image", name: "photo", imageAspect: 1.5, position: [0, 0, 0], scale: [1, 1, 1] });
    expect(added.materialLayers).toEqual([
      expect.objectContaining({ type: "lighting", model: "none", doubleSided: true }),
      expect.objectContaining({
        type: "image",
        enabled: true,
        opacity: 1,
        textureAssetId: hash,
        name: "photo",
        projection: "uv",
        scale: [1, 1],
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
      }),
    ]);
    expect(added.materialLayers![0]).not.toHaveProperty("alphaMode");
    expect(useEditorStore.getState().selectedEntityIds).toEqual([id]);
    expect(collectAssetRefs({ entities: useEditorStore.getState().entities })).toEqual([{ id: hash, kind: "texture" }]);
  });

  it("blends a picture with see-through pixels", async () => {
    const { useEditorStore } = await storeWithLight();

    const id = useEditorStore.getState().addImagePlane("logo", hash, 1, true);

    expect(useEditorStore.getState().entities.find((e) => e.id === id)!.materialLayers![0]).toMatchObject({ type: "lighting", alphaMode: "BLEND" });
  });

  it("is one undo step and puts the pen down", async () => {
    const { useEditorStore } = await storeWithLight();
    useEditorStore.getState().setPenTool({ mode: "draw", pathId: null, selectedPoints: [] });
    const stepsBefore = useEditorStore.temporal.getState().pastStates.length;

    useEditorStore.getState().addImagePlane("photo", hash, 1, false);

    expect(useEditorStore.getState().penTool).toBeNull();
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(stepsBefore + 1);
    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().entities.map((e) => e.id)).toEqual(["directional-light-1"]);
  });

  it("adds nothing in a view-only tab", async () => {
    const { useEditorStore } = await storeWithLight();
    const before = useEditorStore.getState().entities;
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().addImagePlane("photo", hash, 1, false);

    expect(useEditorStore.getState().entities).toBe(before);
  });

  it("keeps a plane through save and reload", async () => {
    const { useEditorStore, selectSceneContent } = await storeWithLight();
    useEditorStore.getState().addImagePlane("photo", hash, 0.75, true);
    const content = selectSceneContent(useEditorStore.getState());
    const saved = parseSceneDocument(JSON.parse(JSON.stringify(toSceneDocument(content))));

    useEditorStore.getState().loadScene(null);
    useEditorStore.getState().loadScene(saved.ok ? saved.content : null);

    expect(useEditorStore.getState().entities).toEqual(content.entities);
  });
});

describe("pen tool", () => {
  const drawing = { mode: "draw" as const, pathId: null, selectedPoints: [] };

  it("turns on and off without an undo step or a save", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [light] });

    useEditorStore.getState().setPenTool(drawing);
    expect(useEditorStore.getState().penTool).toEqual(drawing);
    useEditorStore.getState().setPenTool(null);

    expect(useEditorStore.temporal.getState().pastStates).toHaveLength(0);
    expect(Object.keys(persisted().state)).not.toContain("penTool");
  });

  it("is off in Play, during a ▶ preview, and while view only, and doesn't turn on then", async () => {
    const { useEditorStore } = await loadStore();
    const store = () => useEditorStore.getState();
    store().loadScene({ entities: [light] });

    for (const [start, stop] of [
      [() => store().setPreviewMode(true), () => store().setPreviewMode(false)],
      [() => store().setPreviewingAction("action-1"), () => store().setPreviewingAction(null)],
      [() => store().setReadOnly("openElsewhere"), () => store().setReadOnly(null)],
    ]) {
      store().setPenTool(drawing);
      start();
      expect(store().penTool).toBeNull();
      store().setPenTool(drawing);
      expect(store().penTool).toBeNull();
      stop();
    }
  });

  it("is off in a newly opened scene", async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().setPenTool(drawing);
    useEditorStore.getState().loadScene(null);
    expect(useEditorStore.getState().penTool).toBeNull();
  });
});

describe("depth layers", () => {
  const storeWithCube = async () => {
    const { useEditorStore } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [light] });
    const cubeId = useEditorStore.getState().addEntity("cube");
    const cube = () => useEditorStore.getState().entities.find((e) => e.id === cubeId)!;
    const depthOf = () => cube().materialLayers!.find((layer) => layer.type === "depth");
    return { useEditorStore, createDepthLayer, cubeId, cube, depthOf };
  };

  it("adds Depth layers (as many as wanted), removable, in one undo step each", async () => {
    const { useEditorStore, cubeId, cube, depthOf } = await storeWithCube();

    useEditorStore.getState().addMaterialLayer(cubeId, "depth");
    useEditorStore.getState().addMaterialLayer(cubeId, "depth");

    expect(cube().materialLayers!.filter((layer) => layer.type === "depth")).toHaveLength(2);
    expect(depthOf()).toMatchObject({ type: "depth", enabled: true, gradientType: "radial", originType: "vector", space: "local", near: 0, far: 2 });
    useEditorStore.getState().removeMaterialLayer(cubeId, depthOf()!.id);
    useEditorStore.getState().removeMaterialLayer(cubeId, depthOf()!.id);
    expect(depthOf()).toBeUndefined();
    useEditorStore.temporal.getState().undo();
    expect(cube().materialLayers!.filter((layer) => layer.type === "depth")).toHaveLength(1);
  });

  it("ends a new layer's ramp at the object's reach when it's measured, and at 2 otherwise", async () => {
    const { useEditorStore, cubeId, depthOf } = await storeWithCube();

    useEditorStore.getState().addMaterialLayer(cubeId, "depth", 0.87);
    expect(depthOf()).toMatchObject({ near: 0, far: 0.87 });

    useEditorStore.getState().removeMaterialLayer(cubeId, depthOf()!.id);
    useEditorStore.getState().addMaterialLayer(cubeId, "depth", 0);
    expect(depthOf()).toMatchObject({ near: 0, far: 2 });
  });

  it("gives a duplicate its own copy of the origin and stops", async () => {
    const { useEditorStore, cubeId, depthOf } = await storeWithCube();
    useEditorStore.getState().addMaterialLayer(cubeId, "depth");

    useEditorStore.getState().duplicateEntity([cubeId]);
    const copy = useEditorStore.getState().entities.at(-1)!.materialLayers!.find((layer) => layer.type === "depth")!;

    expect(copy).toEqual(depthOf());
    expect(copy.type === "depth" && copy.origin).not.toBe(depthOf()!.type === "depth" && depthOf()!.origin);
    expect(copy.type === "depth" && copy.stops[0]).not.toBe(depthOf()!.type === "depth" && depthOf()!.stops[0]);
  });

  it("is edited in the viewport in a mode the pen, Play and view only end", async () => {
    const { useEditorStore, cubeId } = await storeWithCube();
    const pen = { mode: "draw" as const, pathId: null, selectedPoints: [] };

    useEditorStore.getState().setPenTool(pen);
    useEditorStore.getState().setDepthEdit(cubeId);
    expect(useEditorStore.getState()).toMatchObject({ depthEdit: cubeId, penTool: null });
    useEditorStore.getState().setPenTool(pen);
    expect(useEditorStore.getState().depthEdit).toBeNull();

    useEditorStore.getState().setDepthEdit(cubeId);
    useEditorStore.getState().setPreviewMode(true);
    expect(useEditorStore.getState().depthEdit).toBeNull();
    useEditorStore.getState().setDepthEdit(cubeId);
    expect(useEditorStore.getState().depthEdit).toBeNull(); // not while playing
    useEditorStore.getState().setPreviewMode(false);

    useEditorStore.getState().setDepthEdit(cubeId);
    useEditorStore.getState().setReadOnly("openElsewhere");
    expect(useEditorStore.getState().depthEdit).toBeNull();
    useEditorStore.getState().setDepthEdit(cubeId);
    expect(useEditorStore.getState().depthEdit).toBeNull();
  });

  it("can't be added in a view-only tab", async () => {
    const { useEditorStore, cubeId } = await storeWithCube();
    const before = useEditorStore.getState().entities;
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().addMaterialLayer(cubeId, "depth");

    expect(useEditorStore.getState().entities).toBe(before);
  });
});

describe("the material layer stack", () => {
  const storeWithCube = async () => {
    const { useEditorStore, selectSceneContent } = await loadStore();
    useEditorStore.getState().loadScene({ entities: [light] });
    const cubeId = useEditorStore.getState().addEntity("cube");
    const cube = () => useEditorStore.getState().entities.find((e) => e.id === cubeId)!;
    const types = () => cube().materialLayers!.map((layer) => layer.type);
    const idOf = (type: string, nth = 0) => cube().materialLayers!.filter((layer) => layer.type === type)[nth].id;
    return { useEditorStore, selectSceneContent, cubeId, cube, types, idOf };
  };

  it("starts a 3D object with Lighting on top of a Color layer, both Normal", async () => {
    const { cube, types } = await storeWithCube();

    expect(types()).toEqual(["lighting", "color"]);
    expect(cube().materialLayers!.every((layer) => layer.blendMode === "normal" && layer.opacity === 1 && layer.enabled)).toBe(true);
  });

  it("adds Color layers just under Lighting, in the colour of the one under them", async () => {
    const { useEditorStore, cubeId, cube, types } = await storeWithCube();
    const color = (cube().materialLayers![1] as { color: string }).color;

    useEditorStore.getState().addMaterialLayer(cubeId, "color");
    useEditorStore.getState().addMaterialLayer(cubeId, "depth");

    expect(types()).toEqual(["lighting", "depth", "color", "color"]);
    expect(cube().materialLayers![2]).toMatchObject({ type: "color", color });
  });

  it("never removes Lighting, and removes Color only while another colour layer stays", async () => {
    const { useEditorStore, cubeId, types, idOf } = await storeWithCube();

    useEditorStore.getState().removeMaterialLayer(cubeId, idOf("lighting"));
    useEditorStore.getState().removeMaterialLayer(cubeId, idOf("color"));
    expect(types()).toEqual(["lighting", "color"]);

    useEditorStore.getState().addMaterialLayer(cubeId, "depth");
    useEditorStore.getState().removeMaterialLayer(cubeId, idOf("color"));
    expect(types()).toEqual(["lighting", "depth"]);
    useEditorStore.getState().removeMaterialLayer(cubeId, idOf("depth"));
    expect(types()).toEqual(["lighting", "depth"]);
  });

  it("switches a layer's type, keeping its ID, eye, opacity, blend mode and Mode", async () => {
    const { useEditorStore, cubeId, cube, types, idOf } = await storeWithCube();
    const colorId = idOf("color");
    useEditorStore.getState().updateMaterialLayer(cubeId, colorId, { opacity: 0.5, blendMode: "screen" });

    useEditorStore.getState().switchMaterialLayerType(cubeId, colorId, "depth", 1.5);
    expect(cube().materialLayers![1]).toMatchObject({ id: colorId, type: "depth", opacity: 0.5, blendMode: "screen", far: 1.5 });

    useEditorStore.getState().updateMaterialLayer(cubeId, colorId, { mask: true });
    useEditorStore.getState().switchMaterialLayerType(cubeId, colorId, "noise");
    expect(cube().materialLayers![1]).toMatchObject({ id: colorId, type: "noise", mask: true, opacity: 0.5 });
    useEditorStore.getState().switchMaterialLayerType(cubeId, colorId, "color"); // Color has no Mask mode
    expect(cube().materialLayers![1]).not.toHaveProperty("mask");

    useEditorStore.getState().addMaterialLayer(cubeId, "color");
    useEditorStore.getState().switchMaterialLayerType(cubeId, idOf("color"), "gradient");
    expect(types()).toEqual(["lighting", "gradient", "color"]);

    useEditorStore.getState().switchMaterialLayerType(cubeId, idOf("lighting"), "color");
    expect(types()).toEqual(["lighting", "gradient", "color"]);
  });

  it("adds a Fresnel layer over Lighting, where it glows", async () => {
    const { useEditorStore, cubeId, types } = await storeWithCube();

    useEditorStore.getState().addMaterialLayer(cubeId, "fresnel");
    useEditorStore.getState().addMaterialLayer(cubeId, "noise");
    expect(types()).toEqual(["fresnel", "lighting", "noise", "color"]);
  });

  it("moves layers over and under Lighting, as one undo step", async () => {
    const { useEditorStore, cubeId, types, idOf } = await storeWithCube();
    useEditorStore.getState().addMaterialLayer(cubeId, "depth");

    useEditorStore.getState().moveMaterialLayer(cubeId, idOf("depth"), 2);
    expect(types()).toEqual(["lighting", "color", "depth"]);
    useEditorStore.getState().moveMaterialLayer(cubeId, idOf("color"), 0);
    expect(types()).toEqual(["color", "lighting", "depth"]);
    useEditorStore.temporal.getState().undo();
    expect(types()).toEqual(["lighting", "color", "depth"]);
  });

  it("sets the object's opacity, leaving it off the object at 1", async () => {
    const { useEditorStore, cubeId, cube } = await storeWithCube();

    useEditorStore.getState().setEntityOpacity({ [cubeId]: 0.25 });
    expect(cube().opacity).toBe(0.25);
    useEditorStore.getState().setEntityOpacity({ [cubeId]: 1 });
    expect(cube()).not.toHaveProperty("opacity");
  });

  it("saves and reloads material assets with the scene, and undoes them", async () => {
    const { useEditorStore, selectSceneContent } = await storeWithCube();
    const materials = { m: { id: "m", name: "Gloss", layers: [] } };

    useEditorStore.getState().loadScene({ entities: [light], materials });

    expect(selectSceneContent(useEditorStore.getState()).materials).toEqual(materials);
    expect(useEditorStore.getState().materials).not.toBe(materials);
  });

  it("changes nothing in a view-only tab", async () => {
    const { useEditorStore, cubeId, idOf } = await storeWithCube();
    const before = useEditorStore.getState().entities;
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().addMaterialLayer(cubeId, "color");
    useEditorStore.getState().switchMaterialLayerType(cubeId, idOf("color"), "depth");
    useEditorStore.getState().moveMaterialLayer(cubeId, idOf("color"), 0);
    useEditorStore.getState().setEntityOpacity({ [cubeId]: 0.5 });

    expect(useEditorStore.getState().entities).toBe(before);
  });
});

describe("colour and opacity in states (task D6)", () => {
  const layers = (color: string) =>
    [
      { id: `light-${color}`, type: "lighting", model: "phong", opacity: 1, blendMode: "normal", enabled: true },
      { id: `top-${color}`, type: "color", color, opacity: 1, blendMode: "normal", enabled: true },
      { id: `under-${color}`, type: "color", color: "#111111", opacity: 1, blendMode: "normal", enabled: true },
    ] as unknown as NonNullable<Entity["materialLayers"]>;
  const topColor = (stack: Entity["materialLayers"]) => (stack?.find((layer) => layer.type === "color") as { color: string } | undefined)?.color;

  // A red cube of its own, two cubes on one green material asset, and a group (no material).
  const storeWithCubes = async () => {
    const module = await loadStore();
    module.useEditorStore.getState().loadScene({
      entities: [
        entity("own", { materialLayers: layers("#ff0000") }),
        entity("a", { materialAssetId: "m", materialLayers: [] }),
        entity("b", { materialAssetId: "m", materialLayers: [] }),
        entity("group", { type: "group" }),
      ],
      materials: { m: { id: "m", name: "Material", layers: layers("#00ff00") } },
    } as never);
    const get = () => module.useEditorStore.getState();
    const find = (id: string) => get().entities.find((each) => each.id === id)!;
    return { ...module, get, find };
  };

  it("writes Base edits to the object's opacity and its top Color layer", async () => {
    const { get, find } = await storeWithCubes();

    get().updateShownLooks({ own: { color: "#0000ff", opacity: 0.5 } });

    expect(find("own").opacity).toBe(0.5);
    expect(topColor(find("own").materialLayers)).toBe("#0000ff");
    expect(find("own").materialLayers![2]).toMatchObject({ color: "#111111" });
    expect(get().animation.states).toEqual({});
  });

  it("writes the colour and opacity edits of an object on an asset to the asset, so every object using it changes", async () => {
    const { get, find, selectDrawnEntities } = await storeWithCubes();

    get().updateShownLooks({ a: { color: "#0000ff", opacity: 0.5 } });

    expect(topColor(get().materials.m.layers)).toBe("#0000ff");
    expect(get().materials.m.opacity).toBe(0.5);
    expect(find("a")).toMatchObject({ materialLayers: [] });
    expect(find("a").opacity).toBeUndefined();
    const drawn = selectDrawnEntities(get());
    expect(drawn.find((each) => each.id === "a")!.opacity).toBe(0.5);
    expect(drawn.find((each) => each.id === "b")!.opacity).toBe(0.5);
    expect(drawn.find((each) => each.id === "own")!.opacity).toBeUndefined();

    get().updateShownLooks({ b: { opacity: 1 } });
    expect(get().materials.m).not.toHaveProperty("opacity");
  });

  it("sets an asset's opacity from the Material Builder, clamped, as one undo step", async () => {
    const { useEditorStore, get } = await storeWithCubes();
    const steps = useEditorStore.temporal.getState().pastStates.length;

    get().setMaterialAssetOpacity("m", 0.25);
    expect(get().materials.m.opacity).toBe(0.25);
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(steps + 1);

    get().setMaterialAssetOpacity("m", -3);
    expect(get().materials.m.opacity).toBe(0);
    get().setMaterialAssetOpacity("m", 9);
    expect(get().materials.m).not.toHaveProperty("opacity");
    get().setMaterialAssetOpacity("gone", 0.5);
    expect(Object.keys(get().materials)).toEqual(["m"]);
  });

  it("adds a copy of a material from the library as an asset of the scene, as one undo step", async () => {
    const { useEditorStore, get } = await storeWithCubes();
    const source = { name: "Glass", layers: layers("#0000ff"), opacity: 0.4 };
    const steps = useEditorStore.temporal.getState().pastStates.length;

    const assetId = get().addMaterialAsset(source);

    const added = get().materials[assetId];
    expect(added).toMatchObject({ id: assetId, name: "Glass", opacity: 0.4 });
    expect(topColor(added.layers)).toBe("#0000ff");
    // Its own layers, under new IDs: nothing is shared with the library's copy.
    expect(added.layers).not.toBe(source.layers);
    expect(added.layers.map((layer) => layer.id)).not.toEqual(source.layers.map((layer) => layer.id));
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(steps + 1);

    const solidId = get().addMaterialAsset({ name: "Solid", layers: layers("#ffffff") });
    expect(get().materials[solidId]).not.toHaveProperty("opacity");

    useEditorStore.setState({ readOnlyReason: "openElsewhere" });
    expect(get().addMaterialAsset(source)).toBe("");
  });

  it("leaves the opacity of an object on an asset alone when its own is set", async () => {
    const { get, find } = await storeWithCubes();

    get().setEntityOpacity({ a: 0.3, own: 0.3 });

    expect(find("a").opacity).toBeUndefined();
    expect(find("own").opacity).toBe(0.3);
    expect(get().materials.m).not.toHaveProperty("opacity");
  });

  it("writes edits to the state an object is shown in, and leaves the object alone", async () => {
    const { get } = await storeWithCubes();
    const stateId = get().addState("own");
    const before = { entities: get().entities, materials: get().materials };

    get().updateShownLooks({ own: { color: "#0000ff", opacity: 0 } });

    expect(get().animation.states[stateId].values).toEqual({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], color: "#0000ff", opacity: 0 });
    expect(get().entities).toBe(before.entities);
    expect(get().materials).toBe(before.materials);
  });

  it("never gives a state the colour or opacity of an object on a material asset: both edit the asset", async () => {
    const { get, find } = await storeWithCubes();
    const stateId = get().addState("a");

    get().updateShownLooks({ a: { color: "#0000ff", opacity: 0.25 } });

    expect(get().animation.states[stateId].values).not.toHaveProperty("color");
    expect(get().animation.states[stateId].values).not.toHaveProperty("opacity");
    expect(topColor(get().materials.m.layers)).toBe("#0000ff");
    expect(get().materials.m.opacity).toBe(0.25);
    expect(find("a").opacity).toBeUndefined();
  });

  it("drops the colours and opacities an object's states set, and its own opacity, when it starts using a material asset, in the same undo step", async () => {
    const { useEditorStore, get, find } = await storeWithCubes();
    get().updateShownLooks({ own: { opacity: 0.6 } });
    const stateId = get().addState("own");
    get().updateShownLooks({ own: { color: "#0000ff", opacity: 0.3 } });
    const steps = useEditorStore.temporal.getState().pastStates.length;

    get().applyMaterialAsset("m", ["own"]);

    expect(find("own").materialAssetId).toBe("m");
    expect(find("own").opacity).toBeUndefined();
    expect(get().animation.states[stateId].values).toEqual({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(steps + 1);

    useEditorStore.temporal.getState().undo();
    expect(find("own").materialAssetId).toBeUndefined();
    expect(find("own").opacity).toBe(0.6);
    expect(get().animation.states[stateId].values).toMatchObject({ color: "#0000ff", opacity: 0.3 });
  });

  it("gives a material made from an object that object's opacity, and a detached object its asset's", async () => {
    const { get, find } = await storeWithCubes();
    get().updateShownLooks({ own: { opacity: 0.6 } });

    const assetId = get().createMaterialAsset("own");
    expect(get().materials[assetId].opacity).toBe(0.6);
    expect(find("own").opacity).toBeUndefined();

    get().setMaterialAssetOpacity(assetId, 0.2);
    get().detachMaterialAsset(["own"]);
    expect(find("own").opacity).toBe(0.2);
    expect(find("own").materialAssetId).toBeUndefined();

    // Deleting an asset detaches its users the same way.
    get().setMaterialAssetOpacity("m", 0.7);
    get().removeMaterialAsset("m");
    expect(find("a").opacity).toBe(0.7);
    expect(find("b").opacity).toBe(0.7);
  });

  it("drops them too when a material asset is made from the object", async () => {
    const { get, find } = await storeWithCubes();
    const stateId = get().addState("own");
    get().updateShownLooks({ own: { color: "#0000ff" } });

    const assetId = get().createMaterialAsset("own");

    expect(find("own").materialAssetId).toBe(assetId);
    expect(topColor(get().materials[assetId].layers)).toBe("#ff0000");
    expect(get().animation.states[stateId].values).not.toHaveProperty("color");
  });

  it("lets a detached object's states set its colour again", async () => {
    const { get, find } = await storeWithCubes();
    const stateId = get().addState("a");
    get().detachMaterialAsset(["a"]);

    get().updateShownLooks({ a: { color: "#0000ff" } });

    expect(get().animation.states[stateId].values.color).toBe("#0000ff");
    expect(topColor(find("a").materialLayers)).toBe("#00ff00");
    expect(topColor(get().materials.m.layers)).toBe("#00ff00");
  });

  it("doesn't snapshot colour or opacity into a new state, so recolouring Base still reaches it", async () => {
    const { get } = await storeWithCubes();
    get().updateShownLooks({ own: { opacity: 0.5 } });

    const stateId = get().addState("own");

    expect(get().animation.states[stateId].values).not.toHaveProperty("color");
    expect(get().animation.states[stateId].values).not.toHaveProperty("opacity");
  });

  it("routes each object of one edit by the state it's shown in, as one undo step", async () => {
    const { useEditorStore, get, find } = await storeWithCubes();
    const stateId = get().addState("own");
    const steps = useEditorStore.temporal.getState().pastStates.length;

    get().updateShownLooks({ own: { color: "#0000ff", opacity: 0.2 }, a: { color: "#0000ff", opacity: 0.2 } });

    expect(get().animation.states[stateId].values).toMatchObject({ color: "#0000ff", opacity: 0.2 });
    expect(topColor(find("own").materialLayers)).toBe("#ff0000");
    expect(find("own").opacity).toBeUndefined();
    expect(topColor(get().materials.m.layers)).toBe("#0000ff");
    expect(get().materials.m.opacity).toBe(0.2);
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(steps + 1);

    useEditorStore.temporal.getState().undo();
    expect(get().animation.states[stateId].values).not.toHaveProperty("color");
    expect(topColor(get().materials.m.layers)).toBe("#00ff00");
    expect(get().materials.m).not.toHaveProperty("opacity");
  });

  it("resets a state's colour or opacity to Base", async () => {
    const { get } = await storeWithCubes();
    const stateId = get().addState("own");
    get().updateShownLooks({ own: { color: "#0000ff", opacity: 0.3 } });

    get().clearStateValue(stateId, "color");

    expect(get().animation.states[stateId].values).not.toHaveProperty("color");
    expect(get().animation.states[stateId].values.opacity).toBe(0.3);
  });

  it("keeps opacity inside 0 to 1, and drops a colour for an object with no Color layer or no material", async () => {
    const { useEditorStore, get, find } = await storeWithCubes();
    get().updateShownLooks({ own: { opacity: 7 } });
    expect(find("own").opacity).toBeUndefined();

    const stateId = get().addState("own");
    get().updateShownLooks({ own: { opacity: -2 } });
    expect(get().animation.states[stateId].values.opacity).toBe(0);

    const groupState = get().addState("group");
    const steps = useEditorStore.temporal.getState().pastStates.length;
    get().updateShownLooks({ group: { color: "#0000ff", opacity: 0.5 }, missing: { opacity: 0.5 } });
    expect(get().animation.states[groupState].values).not.toHaveProperty("color");
    expect(get().animation.states[groupState].values).not.toHaveProperty("opacity");
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(steps);
  });

  it("changes nothing while the scene is view only", async () => {
    const { get, find } = await storeWithCubes();
    const stateId = get().addState("own");
    get().setReadOnly("openElsewhere");

    get().updateShownLooks({ own: { color: "#0000ff", opacity: 0.2 }, a: { color: "#0000ff", opacity: 0.2 } });

    expect(get().animation.states[stateId].values).not.toHaveProperty("color");
    expect(get().animation.states[stateId].values).not.toHaveProperty("opacity");
    expect(get().materials.m).not.toHaveProperty("opacity");
    expect(topColor(get().materials.m.layers)).toBe("#00ff00");
  });

  it("keeps a state's colour and opacity through a save and a reload", async () => {
    const { get, selectSceneContent } = await storeWithCubes();
    const stateId = get().addState("own");
    get().updateShownLooks({ own: { color: "#0000ff", opacity: 0 } });

    const parsed = parseSceneDocument(JSON.parse(JSON.stringify(toSceneDocument(selectSceneContent(get())))));
    expect(parsed.ok).toBe(true);
    get().loadScene(parsed.ok ? parsed.content : null);

    expect(get().animation.states[stateId].values).toMatchObject({ color: "#0000ff", opacity: 0 });
  });
});

describe("scene cameras", () => {
  const withView = async () => {
    const loaded = await loadStore();
    const { useEditorStore } = loaded;
    useEditorStore.getState().loadScene({ entities: [entity("cube-1"), light] });
    useEditorStore.getState().updateProfileData("personal", { position: [4, 3, 6], target: [1, 0, 0], fov: 60, near: 0.5, far: 300 });
    return loaded;
  };
  const cameraOf = (useEditorStore: Awaited<ReturnType<typeof loadStore>>["useEditorStore"], id: string) =>
    useEditorStore.getState().entities.find((each) => each.id === id)!;

  it("are added where the personal camera is, looking at its target, with its lens and copies of its vectors", async () => {
    const { useEditorStore } = await withView();
    const id = useEditorStore.getState().addEntity("camera");
    const camera = cameraOf(useEditorStore, id);
    const profile = useEditorStore.getState().cameraProfiles.personal;

    expect(camera).toMatchObject({ type: "camera", name: "Camera", position: [4, 3, 6], visible: true, locked: false });
    expect(camera.materialLayers).toBeUndefined();
    expect(camera.camera).toEqual({ projection: "perspective", fov: 60, orthoSize: 5, near: 0.5, far: 300 });
    expect(camera.position).not.toBe(profile.position);
    expect(useEditorStore.getState().selectedEntityIds).toEqual([id]);
    // It looks down its -Z at the target.
    const looks = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(...camera.rotation));
    const toTarget = new THREE.Vector3(1, 0, 0).sub(new THREE.Vector3(4, 3, 6)).normalize();
    expect(looks.distanceTo(toTarget)).toBeLessThan(1e-6);

    profile.position[0] = 99;
    expect(cameraOf(useEditorStore, id).position[0]).toBe(4);
  });

  it("take the defaults when made by the factory alone", async () => {
    const { createEntity } = await import("../scene/entityFactories");
    const { DEFAULT_CAMERA_PROFILE } = await import("../scene/defaults");
    const a = createEntity("camera");
    const b = createEntity("camera");

    expect(a.camera).toEqual({ projection: "perspective", fov: DEFAULT_CAMERA_PROFILE.fov, orthoSize: 5, near: DEFAULT_CAMERA_PROFILE.near, far: DEFAULT_CAMERA_PROFILE.far });
    expect(a.camera).not.toBe(b.camera);
  });

  it("change their lens together, one or several, in one undo step, leaving other objects alone", async () => {
    const { useEditorStore } = await withView();
    const a = useEditorStore.getState().addEntity("camera");
    const b = useEditorStore.getState().addEntity("camera");
    const cube = cameraOf(useEditorStore, "cube-1");
    const undoBefore = useEditorStore.temporal.getState().pastStates.length;

    useEditorStore.getState().updateSceneCameras([a, b, "cube-1"], { fov: 30, projection: "orthographic" });

    expect(cameraOf(useEditorStore, a).camera).toMatchObject({ fov: 30, projection: "orthographic", near: 0.5 });
    expect(cameraOf(useEditorStore, b).camera).toMatchObject({ fov: 30, projection: "orthographic" });
    expect(cameraOf(useEditorStore, "cube-1")).toBe(cube);
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(undoBefore + 1);

    useEditorStore.getState().updateSceneCameras([a], { near: 2 });
    expect(cameraOf(useEditorStore, a).camera!.near).toBe(2);
    expect(cameraOf(useEditorStore, b).camera!.near).toBe(0.5);

    useEditorStore.temporal.getState().undo();
    expect(cameraOf(useEditorStore, a).camera!.near).toBe(0.5);
  });

  it("ignore a lens value that isn't a positive number", async () => {
    const { useEditorStore } = await withView();
    const id = useEditorStore.getState().addEntity("camera");
    const before = cameraOf(useEditorStore, id);

    for (const bad of [{ fov: 0 }, { near: -1 }, { far: Number.NaN }, { orthoSize: Infinity }]) {
      useEditorStore.getState().updateSceneCameras([id], bad);
    }
    expect(cameraOf(useEditorStore, id)).toBe(before);
  });

  it("can't be added or changed while view only", async () => {
    const { useEditorStore } = await withView();
    const id = useEditorStore.getState().addEntity("camera");
    const before = useEditorStore.getState().entities;
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().updateSceneCameras([id], { fov: 20 });
    useEditorStore.getState().addEntity("camera");

    expect(useEditorStore.getState().entities).toBe(before);
    useEditorStore.getState().setReadOnly(null);
  });

  it("duplicate with a lens of their own", async () => {
    const { useEditorStore } = await withView();
    const id = useEditorStore.getState().addEntity("camera");
    useEditorStore.getState().duplicateEntity([id]);
    const copy = useEditorStore.getState().entities.at(-1)!;

    expect(copy.type).toBe("camera");
    expect(copy.camera).toEqual(cameraOf(useEditorStore, id).camera);
    expect(copy.camera).not.toBe(cameraOf(useEditorStore, id).camera);
    useEditorStore.getState().updateSceneCameras([copy.id], { fov: 20 });
    expect(cameraOf(useEditorStore, id).camera!.fov).toBe(60);
  });

  it("survive save and reload", async () => {
    const { useEditorStore, selectSceneContent } = await withView();
    const id = useEditorStore.getState().addEntity("camera");
    useEditorStore.getState().updateSceneCameras([id], { projection: "orthographic", orthoSize: 8 });
    const saved = cameraOf(useEditorStore, id);

    const document = JSON.parse(JSON.stringify(toSceneDocument(selectSceneContent(useEditorStore.getState()))));
    const reopened = await loadStore();
    const parsed = parseSceneDocument(document);
    reopened.useEditorStore.getState().loadScene(parsed.ok ? parsed.content : null);

    expect(cameraOf(reopened.useEditorStore, id)).toEqual(saved);
  });

  it("go with their states, their events, and other objects' actions on them in one step, and one undo brings it all back", async () => {
    const { useEditorStore } = await withView();
    const id = useEditorStore.getState().addEntity("camera");
    const stateId = useEditorStore.getState().addState(id);
    useEditorStore.getState().setStateValues(stateId, { position: [0, 9, 0] });
    useEditorStore.getState().setViewedState(id, null);
    const ownEvent = useEditorStore.getState().addEvent(id, "start");
    const cubeEvent = useEditorStore.getState().addEvent("cube-1", "mouseDown");
    const cubeAction = useEditorStore.getState().animation.events[cubeEvent].actions[0] as TransitionAction;
    useEditorStore.getState().updateEvent(cubeEvent, { actions: [cubeAction, { ...cubeAction, id: "on-camera", targetId: id, steps: [{ to: stateId, duration: 1, easing: "linear" }] }] });
    const before = { entities: useEditorStore.getState().entities, animation: useEditorStore.getState().animation };
    const undoBefore = useEditorStore.temporal.getState().pastStates.length;

    useEditorStore.getState().removeEntity([id]);

    const after = useEditorStore.getState();
    expect(after.entities.some((each) => each.id === id)).toBe(false);
    expect(after.animation.states[stateId]).toBeUndefined();
    expect(after.animation.events[ownEvent]).toBeUndefined();
    expect(transitionsOf(after.animation.events[cubeEvent].actions).map((action) => action.targetId)).toEqual(["cube-1"]);
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(undoBefore + 1);

    useEditorStore.temporal.getState().undo();
    expect(useEditorStore.getState().entities).toEqual(before.entities);
    expect(useEditorStore.getState().animation).toEqual(before.animation);
  });
});

describe("looking through a scene camera (C6)", () => {
  const withCamera = async () => {
    const loaded = await loadStore();
    const { useEditorStore } = loaded;
    useEditorStore.getState().loadScene({ entities: [entity("cube-1"), light] });
    const cameraId = useEditorStore.getState().addEntity("camera");
    return { ...loaded, cameraId };
  };
  const active = async (state: Parameters<typeof import("../scene/activeCamera").resolveActiveCamera>[0]) =>
    (await import("../scene/activeCamera")).resolveActiveCamera(state);

  it("is picked like a profile, and nothing else changes", async () => {
    const { useEditorStore, cameraId } = await withCamera();
    const undoBefore = useEditorStore.temporal.getState().pastStates.length;
    const personal = useEditorStore.getState().cameraProfiles.personal;

    useEditorStore.getState().setActiveProfile(cameraId);

    expect((await active(useEditorStore.getState())).kind).toBe("entity");
    expect(useEditorStore.getState().cameraProfiles.personal).toBe(personal);
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(undoBefore);
  });

  it("falls back to the personal camera when deleted, and one undo looks through it again", async () => {
    const { useEditorStore, cameraId } = await withCamera();
    useEditorStore.getState().setActiveProfile(cameraId);

    useEditorStore.getState().removeEntity([cameraId]);
    expect(await active(useEditorStore.getState())).toMatchObject({ kind: "profile", id: "personal" });

    useEditorStore.temporal.getState().undo();
    expect(await active(useEditorStore.getState())).toMatchObject({ kind: "entity", id: cameraId });
  });

  it("can't be deleted while view only", async () => {
    const { useEditorStore, cameraId } = await withCamera();
    useEditorStore.getState().setActiveProfile(cameraId);
    useEditorStore.getState().setReadOnly("openElsewhere");

    useEditorStore.getState().removeEntity([cameraId]);

    expect(await active(useEditorStore.getState())).toMatchObject({ kind: "entity", id: cameraId });
    useEditorStore.getState().setReadOnly(null);
  });

  it("survives save and reload, and a saved ID that names nothing opens as the personal camera", async () => {
    const { useEditorStore, selectSceneContent, cameraId } = await withCamera();
    useEditorStore.getState().setActiveProfile(cameraId);
    const document = JSON.parse(JSON.stringify(toSceneDocument(selectSceneContent(useEditorStore.getState()))));

    const reopened = await loadStore();
    const parsed = parseSceneDocument(document);
    reopened.useEditorStore.getState().loadScene(parsed.ok ? parsed.content : null);
    expect(reopened.useEditorStore.getState().activeProfileId).toBe(cameraId);

    const dangling = parseSceneDocument({ ...document, scene: { ...document.scene, activeProfileId: "deleted-camera" } });
    reopened.useEditorStore.getState().loadScene(dangling.ok ? dangling.content : null);
    expect(reopened.useEditorStore.getState().activeProfileId).toBe("personal");
  });

  it("takes Field of View edits into the state it's shown in, with the rest of the lens on the camera, in one undo step", async () => {
    const { useEditorStore, cameraId } = await withCamera();
    const stateId = useEditorStore.getState().addState(cameraId); // shown now
    const undoBefore = useEditorStore.temporal.getState().pastStates.length;

    useEditorStore.getState().updateSceneCameras([cameraId], { fov: 80, near: 2 });

    const camera = useEditorStore.getState().entities.find((each) => each.id === cameraId)!;
    expect(useEditorStore.getState().animation.states[stateId].values.fov).toBe(80);
    expect(camera.camera).toMatchObject({ fov: 45, near: 2 });
    expect(useEditorStore.temporal.getState().pastStates.length).toBe(undoBefore + 1);

    useEditorStore.getState().setViewedState(cameraId, null);
    useEditorStore.getState().updateSceneCameras([cameraId], { fov: 30 });
    expect(useEditorStore.getState().entities.find((each) => each.id === cameraId)!.camera!.fov).toBe(30);
    expect(useEditorStore.getState().animation.states[stateId].values.fov).toBe(80);
  });
});
