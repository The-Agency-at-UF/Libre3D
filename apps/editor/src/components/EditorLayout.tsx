/**
 * PURPOSE: The three-pane editor workspace layout shell. Coordinates the left hierarchy sidebar,
 * center 3D viewport canvas with floating toolbars, and right inspector sidebar.
 * Manages global keyboard shortcuts, drag-and-drop file import overlays, and export/share modals.
 */

import { useEffect, useState, type ReactNode } from "react";
import { showAlert } from "./ui/Dialog";

// tsx components for editor scene and UI
import { AssetsBrowser } from "./AssetsBrowser";
import { HierarchyPanel } from "./hierarchy/HierarchyPanel";
import { ViewportCanvas } from "./ViewportCanvas";
import { ViewportOverlays } from "./ViewportOverlays";
import { RightSidebar } from "./RightSidebar";
import { ExportModal } from "./ExportModal";
import { HamburgerMenu, type MenuAccount } from "./HamburgerMenu";
import { FloatingToolbar } from "./FloatingToolbar";
import { PreviewControls } from "./PreviewControls";
import { DropOverlay } from "./DropOverlay";

// Custom state hook to manage right sidebar UI states like exporting, publishing, search, and tab selections
import { useRightSidebarState } from "../hooks/useRightSidebarState";
import { useHotkeys } from "../hooks/useHotkeys";

//import tsx utils for editor export and publish
import { exportLiveScene } from "../utils/exportScene";
import { getLiveScene } from "../viewport/liveViewport";
import { publishScene, PublishError } from "../utils/publishScene";
import { downloadSceneFile } from "../utils/sceneFileTransfers";
import { ApiAuthError } from "../utils/apiFetch";
import { toggleTheme } from "../utils/theme";
import { DEFAULT_CAMERA_PROFILE, DEFAULT_CAMERA_PROFILE_ID } from "../scene/defaults";

//import tsx hook for editor store
import { useEditorStore } from "../store/useEditorStore";

// Dev-only console handle for manual smoke tests (store actions are exercised from the devtools
// console). Set here rather than in main.tsx so the store, and the Three.js it imports, stay in the
// editor's chunks.
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__libre3dStore = useEditorStore;
}

// How long the note Ctrl/Cmd+S shows stays up.
const SAVE_NOTICE_MS = 2_500;

export interface EditorLayoutProps {
  /** The header's back button: its tooltip and where it goes. */
  backTitle: string;
  onBack: () => void;
  /** Under the back button: the scene's name and save status. */
  headerText: ReactNode;
  /** What Ctrl/Cmd+S says, since there's nothing to save by hand: whether the scene is being saved. */
  saveNotice: string;
  /** False while the scene is view only: the menu items that would change it are disabled. */
  canEdit: boolean;
  /** The menu's New Scene and Ctrl+N. */
  onNewFile: () => void;
  /** Who is signed in, with Sign Out, in the menu. Null for a guest. */
  account: MenuAccount | null;
  /** Shown in the floating toolbar's place, e.g. why the scene is view only. Null shows the toolbar. */
  viewOnlyBanner: ReactNode | null;
  /** The cloud scene that Share publishes. Null hides Share (a guest's scene isn't in the cloud). */
  publishing: {
    sceneId: string;
    initialPublishId: string | null;
    /** Saves pending edits (the server publishes what's saved); false when they couldn't be. */
    saveFirst: () => Promise<boolean>;
  } | null;
  /** The scene's name, for the Export dialog's Download Scene (`<name>.libre3d`). */
  sceneName: string;
  /** A `.libre3d` dropped on the editor, and what opening one does, shown on the drop overlay. */
  onOpenSceneFile: (file: File) => void;
  sceneFileAction: string;
}

/*
 * BLOCK: EditorLayout (React Component)
 * PURPOSE: The editor itself: hierarchy, viewport, inspector, preview, and the export/share dialog.
 *          Where the scene comes from and how it's kept are the caller's: the cloud editor
 *          (EditorApp.tsx) adds the editing lock and autosave, the guest editor (GuestEditorApp.tsx)
 *          keeps one scene in this browser.
 */
export function EditorLayout({
  backTitle,
  onBack,
  headerText,
  saveNotice,
  canEdit,
  onNewFile,
  account,
  viewOnlyBanner,
  publishing,
  sceneName,
  onOpenSceneFile,
  sceneFileAction,
}: EditorLayoutProps) {
  // The scene's share link once published. Kept on its row by the server; publishing the first
  // time sets it, and it never changes after that.
  const [publishId, setPublishId] = useState<string | null>(publishing?.initialPublishId ?? null);
  const setEditorState = useEditorStore((state) => state.setEditorState);
  const duplicateEntity = useEditorStore((state) => state.duplicateEntity);
  // Only this flag, not all of `sceneSettings`: a background colour drag would otherwise re-render
  // the whole editor shell on every step.
  const showAxisGuides = useEditorStore((state) => state.sceneSettings.showAxisGuides === true);
  const updateSceneSettings = useEditorStore((state) => state.updateSceneSettings);
  const handleToggleAxisGuides = () => updateSceneSettings({ showAxisGuides: !showAxisGuides });

  const isPreviewMode = useEditorStore((state) => state.isPreviewMode);

  // Leaving the editor (Back, or the projects button) unmounts it without a page
  // reload, so end any preview here: otherwise the editor reopens in preview mode
  // next time.
  useEffect(() => () => useEditorStore.getState().setPreviewMode(false), []);

  // Hook for right sidebar local UI state
  const sidebarUI = useRightSidebarState();

  // Left sidebar width — non-persisted-store UI state (local component state,
  // per the "no parallel stores" rule), persisted like the theme (utils/theme.ts)
  // via a plain localStorage key instead of useEditorStore.
  const LEFT_SIDEBAR_MIN_WIDTH = 220;
  const LEFT_SIDEBAR_MAX_WIDTH = 520;
  const [leftSidebarWidth, setLeftSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem("libre3d-left-sidebar-width"));
    return Number.isFinite(saved) && saved > 0 ? saved : 260;
  });

  const handleSidebarResizeStart = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = leftSidebarWidth;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const next = Math.min(
        LEFT_SIDEBAR_MAX_WIDTH,
        Math.max(LEFT_SIDEBAR_MIN_WIDTH, startWidth + (moveEvent.clientX - startX))
      );
      setLeftSidebarWidth(next);
    };

    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      setLeftSidebarWidth((width) => {
        localStorage.setItem("libre3d-left-sidebar-width", String(width));
        return width;
      });
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  const handleDuplicate = () => {
    const selectedIds = useEditorStore.getState().selectedEntityIds;
    if (selectedIds.length > 0) {
      duplicateEntity(selectedIds);
    } else {
      void showAlert("Please select an object first to duplicate.");
    }
  };

  // Where the personal camera looks from, not its lens (Camera Settings) or its Play settings.
  const handleResetCamera = () => {
    const { position, target, zoom } = DEFAULT_CAMERA_PROFILE;
    useEditorStore.getState().updateProfileData(DEFAULT_CAMERA_PROFILE_ID, { position, target, zoom });
    setEditorState({
      viewportZoom: 100,
      activeProfileId: DEFAULT_CAMERA_PROFILE_ID,
      projectionMode: "perspective"
    });
  };

  // The note Ctrl/Cmd+S shows for a moment. An object, so pressing again restarts the time.
  const [shownSaveNotice, setShownSaveNotice] = useState<{ text: string } | null>(null);

  useEffect(() => {
    if (!shownSaveNotice) return;
    const timer = window.setTimeout(() => setShownSaveNotice(null), SAVE_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [shownSaveNotice]);

  // Global Hotkeys
  useHotkeys({
    onDuplicate: handleDuplicate,
    onNewFile,
    onSave: () => setShownSaveNotice({ text: saveNotice }),
  });

  const handleExportAsset = async (): Promise<void> => {
    if (sidebarUI.isExporting) {
      return;
    }

    const liveScene = getLiveScene();

    if (!liveScene) {
      void showAlert("The live scene is not ready yet.");
      return;
    }

    sidebarUI.setIsExporting(true);

    try {
      const exported = await exportLiveScene(liveScene);

      if (!exported) {
        void showAlert("There is no exportable mesh content in the current scene.");
      }
    } catch (error) {
      console.error("Failed to export the current scene.", error);
      void showAlert("The scene could not be exported. Check the console for details.");
    } finally {
      sidebarUI.setIsExporting(false);
    }
  };


  const handlePublishLink = async (): Promise<void> => {
    if (!publishing || sidebarUI.isPublishing) {
      return;
    }

    sidebarUI.setIsPublishing(true);

    try {
      // The server publishes the scene as saved, so what's on screen is saved first.
      if (!(await publishing.saveFirst())) {
        void showAlert("The scene couldn't be saved, so it wasn't published. Check your connection and try again.");
        return;
      }

      // Publishing requires a signed-in user; the server checks the session's access token.
      const { publishId: published } = await publishScene(publishing.sceneId);
      setPublishId(published);
    } catch (error) {
      if (error instanceof ApiAuthError || error instanceof PublishError) {
        void showAlert(error.message);
        return;
      }

      console.error("Failed to publish the current scene.", error);
      void showAlert("The scene could not be published. Check the console for details.");
    } finally {
      sidebarUI.setIsPublishing(false);
    }
  };

  return (
    <>
      {/* Always in the page: screen readers announce text put into a status, not a new status. */}
      <div role="status">{shownSaveNotice && <div className="save-toast">{shownSaveNotice.text}</div>}</div>
      <div className="editor-shell">
        {/* Left Sidebar */}
        <aside
          className="left-sidebar"
          style={{
            width: leftSidebarWidth,
            // Hidden, not unmounted: the hierarchy panel's collapse state is
            // deliberately non-persisted, so unmounting would reset it every
            // time the user previews.
            ...(isPreviewMode ? { display: "none" } : {}),
          }}
        >
          {/* Top Header Row Container */}
          <div className="left-sidebar-header">
            <button
              className="left-sidebar-header-btn"
              type="button"
              title={backTitle}
              onClick={onBack}
            >
              <i className="ti ti-arrow-left" style={{ fontSize: "16px" }}></i>
            </button>
            
            <div className="left-sidebar-header-text">{headerText}</div>

            <HamburgerMenu
              canEdit={canEdit}
              onNewFile={onNewFile}
              onDuplicate={handleDuplicate}
              onResetCamera={handleResetCamera}
              onToggleTheme={toggleTheme}
              showAxisGuides={showAxisGuides}
              onToggleAxisGuides={handleToggleAxisGuides}
              account={account}
            />
          </div>

          <div className="left-sidebar-tabs">
            <button
              className={`left-sidebar-tab-btn ${sidebarUI.activeSidebarTab === "objects" ? "active" : ""}`}
              type="button"
              onClick={() => sidebarUI.setActiveSidebarTab("objects")}
            >
              Objects
            </button>
            <button
              className={`left-sidebar-tab-btn ${sidebarUI.activeSidebarTab === "assets" ? "active" : ""}`}
              type="button"
              onClick={() => sidebarUI.setActiveSidebarTab("assets")}
            >
              Assets
            </button>
          </div>

          {sidebarUI.activeSidebarTab === "assets" && (
            <div className="left-sidebar-search-box">
              <input
                className="sidebar-search-input"
                type="text"
                placeholder="Search assets..."
                value={sidebarUI.searchQuery}
                onChange={(e) => sidebarUI.setSearchQuery(e.target.value)}
              />
            </div>
          )}

          <div className="outliner-container">
            {sidebarUI.activeSidebarTab === "objects" ? (
              <HierarchyPanel searchQuery={sidebarUI.searchQuery} />
            ) : (
              <AssetsBrowser searchQuery={sidebarUI.searchQuery} assetsView={sidebarUI.assetsView} onAssetsView={sidebarUI.setAssetsView} />
            )}
          </div>

          <div
            className="left-sidebar-resize-handle"
            onPointerDown={handleSidebarResizeStart}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize left sidebar"
          />
        </aside>

        {/* Center Viewport */}
        <div className="viewport-container">
          {/* Floating Layout Toolbar, or why there's none (e.g. the scene is open for editing elsewhere) */}
          {!isPreviewMode &&
            (viewOnlyBanner ?? (
              <FloatingToolbar
                isShapeDropdownOpen={sidebarUI.isShapeDropdownOpen}
                setIsShapeDropdownOpen={sidebarUI.setIsShapeDropdownOpen}
              />
            ))}

          {/* Play draws in this same viewport (without the editor's own objects), so its
              camera is the editor's camera and OrbitControls keep working. */}
          {isPreviewMode && <PreviewControls />}

          <ViewportCanvas />

          {!isPreviewMode && <ViewportOverlays />}
        </div>

        {/* Right Inspector Sidebar */}
        <RightSidebar
          setIsModalOpen={sidebarUI.setIsModalOpen}
          setActiveTab={sidebarUI.setActiveTab}
          canShare={publishing !== null}
          account={account}
          assetsView={sidebarUI.assetsView}
          setAssetsView={sidebarUI.setAssetsView}
        />
      </div>

      <ExportModal
        isModalOpen={sidebarUI.isModalOpen}
        setIsModalOpen={sidebarUI.setIsModalOpen}
        activeTab={sidebarUI.activeTab}
        setActiveTab={sidebarUI.setActiveTab}
        isExporting={sidebarUI.isExporting}
        isPublishing={sidebarUI.isPublishing}
        canShare={publishing !== null}
        publishId={publishId}
        isCopied={sidebarUI.isCopied}
        setIsCopied={sidebarUI.setIsCopied}
        handleExportAsset={handleExportAsset}
        handleDownloadSceneFile={() => void downloadSceneFile(sceneName)}
        handlePublishLink={handlePublishLink}
      />

      <DropOverlay onOpenSceneFile={onOpenSceneFile} sceneFileAction={sceneFileAction} />
    </>
  );
}
