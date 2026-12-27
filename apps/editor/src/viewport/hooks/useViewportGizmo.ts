import { useEffect } from "react";
import * as THREE from "three";
import { ViewportGizmo } from "three-viewport-gizmo";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { useEditorStore } from "../../store/useEditorStore";
import { SCENE_EXPOSURE } from "../canvasOutput";
import { buildGizmoTheme } from "../gizmoTheme";

/** CSS class stamped onto the gizmo's own DOM element (via `options.className`)
 *  so `styles/components.css` can layer the app's glass-panel chrome on top
 *  of it, and so this hook can find that element again later (for the
 *  preview-mode hide below) without the library exposing a public accessor
 *  for its internal DOM node. */
const GIZMO_CLASS_NAME = "libre3d-viewport-gizmo";

/** Fixed width of `.right-sidebar` (296px) plus its 16px right margin, plus
 *  16px of breathing room so the gizmo doesn't sit flush against the
 *  inspector's edge. `.viewport-sandbox-container` (this hook's `container`
 *  option) spans the *entire* viewport width, underneath the absolutely
 *  positioned sidebars (see `.viewport-container { position: absolute;
 *  inset: 0; }` in components.css) — without this offset, a naive
 *  `placement: "top-right"` would park the gizmo directly behind the
 *  inspector panel instead of in the visible 3D view.
 *
 *  The right sidebar's width isn't user-resizable (only the left one is —
 *  see `left-sidebar-resize-handle` in `App.tsx`), so this can be a
 *  constant instead of something measured live off the DOM every resize. */
export const RIGHT_SIDEBAR_CLEARANCE = 296 + 16 + 16;

/** Top offset matching the sidebars' own 16px outer margin, so the gizmo's
 *  top edge lines up with the top of the left/right inspector panels. */
const TOP_OFFSET = 16;

function gizmoOptions(container: HTMLElement) {
  return {
    container,
    placement: "top-right" as const,
    offset: { top: TOP_OFFSET, right: RIGHT_SIDEBAR_CLEARANCE },
    className: GIZMO_CLASS_NAME,
    ...buildGizmoTheme(),
  };
}

/**
 * ============================================================================
 * useViewportGizmo — the top-right "navigation gizmo" (Blender-style)
 * ============================================================================
 *
 * Wires up a `three-viewport-gizmo` `ViewportGizmo` instance: a clickable
 * orientation widget that shows the camera's current facing and lets the
 * user snap to/drag between axis-aligned views, same idea as Blender's
 * viewport gizmo. Colors/typography come from `viewport/gizmoTheme.ts`,
 * which derives them from the app's own CSS design tokens.
 *
 * This replaces the non-interactive axis-orb decoration that used to sit in
 * `ViewportOverlays.tsx` (a static SVG with a tooltip, no click/drag
 * behavior) — see that file for the removal note.
 *
 * ── Why this is its own hook ──────────────────────────────────────────────
 * Mirrors the existing `useViewportControls`/`useViewportRaycaster` split:
 * one viewport concern per hook, each taking the shared `cameraRef` /
 * `rendererRef` refs per `conventions.md` §5 ("shared refs over cached
 * values for the active camera").
 *
 * ── Its own small canvas ──────────────────────────────────────────────────
 * The library (2.2.0, the latest) draws with WebGL only: its axis lines are a
 * GLSL material, which the scene's WebGPURenderer refuses, and it places
 * itself counting pixels from the canvas's bottom edge, where that renderer
 * counts from the top. So the gizmo no longer draws into the scene's canvas.
 * It gets a small canvas of its own, laid exactly over the library's DOM
 * element, with a plain `WebGLRenderer`: the widget looks as it always has,
 * whichever way the scene itself is drawn. `ViewportCanvas.tsx` still calls
 * `gizmoRef.current?.render()` once a frame (useViewportRenderer's
 * `onAfterRender`), through a ref since this hook runs after that one.
 *
 * ── Camera swaps ──────────────────────────────────────────────────────────
 * Unlike `OrbitControls`, `ViewportGizmo` is constructed against one
 * specific camera object, not a ref — so it doesn't automatically follow
 * `cameraRef.current` across perspective ↔ orthographic switches. Rather
 * than rebuilding the gizmo on every switch, `ViewportCanvas.tsx`'s "Sync
 * Camera Profile" effect writes the new camera straight into the public
 * `gizmo.camera` property, exactly like it already does for
 * `orbitControls.object`.
 *
 * ── OrbitControls, not a ref ──────────────────────────────────────────────
 * `attachControls` takes one `OrbitControls` instance, not a ref, but that's
 * fine here: unlike the camera, `useViewportControls` never swaps out the
 * `OrbitControls` instance itself (only its `.object`), so attaching once at
 * construction is correct for the component's lifetime.
 */
export function useViewportGizmo(
  gizmoRef: React.RefObject<ViewportGizmo | null>,
  cameraRef: React.RefObject<THREE.Camera>,
  // The scene's renderer: only waited for, so the gizmo is made once the viewport is.
  rendererRef: React.RefObject<unknown>,
  orbitControlsRef: React.RefObject<OrbitControls | null>,
  containerRef: React.RefObject<HTMLDivElement | null>
) {
  useEffect(() => {
    const renderer = rendererRef.current;
    const container = containerRef.current;
    const orbitControls = orbitControlsRef.current;
    const camera = cameraRef.current;
    if (!renderer || !container || !orbitControls || !camera) return;

    const gizmoRenderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    gizmoRenderer.setPixelRatio(window.devicePixelRatio || 1);
    // Tone-mapped as the scene is: the widget was drawn by the scene's renderer before, and its
    // background disc's colour was chosen under that.
    gizmoRenderer.toneMapping = THREE.NeutralToneMapping;
    gizmoRenderer.toneMappingExposure = SCENE_EXPOSURE;
    const canvas = gizmoRenderer.domElement;
    // Over the library's element and nothing else; that element takes the pointer, not this.
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border-radius:50%;pointer-events:none;";

    const gizmo = new ViewportGizmo(
      camera as THREE.PerspectiveCamera | THREE.OrthographicCamera,
      gizmoRenderer,
      gizmoOptions(container)
    );
    gizmo.attachControls(orbitControls);

    // Keeps the canvas inside the library's element (a theme change may rebuild it) and as big as it.
    // Called every frame, so the element is only looked up again when the canvas has left the page.
    const size = new THREE.Vector2();
    const fitCanvas = () => {
      let element = canvas.parentElement;
      if (!element?.isConnected) {
        element = container.querySelector<HTMLElement>(`.${GIZMO_CLASS_NAME}`);
        if (!element) return;
        element.appendChild(canvas);
        // A rebuild measured the gizmo while the canvas was off the page, so it would draw outside it.
        gizmo.update();
      }
      const { clientWidth: width, clientHeight: height } = element;
      gizmoRenderer.getSize(size);
      if (width > 0 && height > 0 && (size.x !== width || size.y !== height)) {
        gizmoRenderer.setSize(width, height, false);
        gizmo.update();
      }
    };
    fitCanvas();
    gizmo.update();

    // The library draws over what its renderer last drew (in the scene's canvas, that was the
    // scene). On its own canvas, that's its own last frame: wipe it first.
    const drawGizmo = gizmo.render.bind(gizmo);
    gizmo.render = () => {
      fitCanvas();
      gizmoRenderer.clear();
      return drawGizmo();
    };
    gizmoRef.current = gizmo;

    // The gizmo turns the camera itself (a drag on it, or the turn to a clicked axis) and says so
    // on the gizmo, not the controls, so the camera profile never heard of it: Play, autosave, and
    // Share kept the view from before. Once a move is done, the controls read the camera back,
    // and their "change" saves it (useViewportControls): one store write per gizmo move.
    const onGizmoEnd = () => orbitControls.update();
    gizmo.addEventListener("end", onGizmoEnd);

    // Re-theme on dark/light toggle. App.tsx flips a `.light-theme` class on
    // <html> (see tokens.css's `:root.light-theme` block); `gizmoTheme.ts`
    // reads CSS custom properties live, so re-running it after that class
    // changes picks up the new palette automatically. `.set()` fully rebuilds
    // the gizmo's geometry/textures and is explicitly "not recommended for
    // real-time/animation loop use" per the library's own docs — acceptable
    // here because a theme flip is a rare, deliberate user action, not a
    // per-frame update.
    const themeObserver = new MutationObserver(() => {
      gizmo.set(gizmoOptions(container));
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    // Keep the gizmo's DOM sizing/hit-testing in sync with layout changes
    // that resize its container: window resize, left-sidebar drag (which
    // reflows the viewport width), fixed-frame auto-scale, etc. Per the
    // library's own guidance, resize handling calls `update()`, not `set()`.
    const resizeObserver = new ResizeObserver(() => gizmo.update());
    resizeObserver.observe(container);

    // Hide during Play, which shows no editor furniture. ViewportCanvas.tsx
    // skips the gizmo's render then (render() draws even while disabled);
    // this hides its DOM element (used for hit-testing/hover) and stops it
    // answering clicks. Mirrors the `{!isPreviewMode && <ViewportOverlays />}` /
    // `{!isPreviewMode && <FloatingToolbar />}` pattern in EditorLayout.tsx.
    //
    // Orbiting in Play still updates the gizmo (the controls' "change"), and a hidden element
    // measures 0×0, so its draw area shrank to nothing and stayed that way after Stop until the
    // camera next moved. Measuring it again as it comes back fixes that (and catches up on the
    // camera's orientation).
    const unsubscribePreview = useEditorStore.subscribe(
      (state) => state.isPreviewMode,
      (isPreviewMode) => {
        gizmo.enabled = !isPreviewMode;
        const el = container.querySelector<HTMLElement>(`.${GIZMO_CLASS_NAME}`);
        if (el) el.style.display = isPreviewMode ? "none" : "";
        if (!isPreviewMode) gizmo.domUpdate().cameraUpdate();
      },
      { fireImmediately: true }
    );

    return () => {
      unsubscribePreview();
      resizeObserver.disconnect();
      themeObserver.disconnect();
      gizmo.removeEventListener("end", onGizmoEnd);
      gizmo.detachControls();
      gizmo.dispose();
      canvas.remove();
      gizmoRenderer.dispose();
      gizmoRenderer.forceContextLoss();
      if (gizmoRef.current === gizmo) gizmoRef.current = null;
    };
    // Created once against the initial renderer/container/controls instances
    // (all stable for the component's lifetime); camera swaps are handled
    // externally by ViewportCanvas.tsx writing into `gizmo.camera` directly,
    // same rationale as useViewportControls' own top-level effect comment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rendererRef, containerRef, orbitControlsRef]);
}
