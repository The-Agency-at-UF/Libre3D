import { useRef, useState, type KeyboardEvent } from "react";
import { useEditorStore } from "../../store/useEditorStore";
import { HelpMenu } from "../HelpMenu";
import type { MenuAccount } from "../HamburgerMenu";

interface InspectorTopbarProps {
  setIsModalOpen: (open: boolean) => void;
  setActiveTab: (tab: "export" | "share") => void;
  /** False hides the Share button (a guest's scene isn't in the cloud). */
  canShare: boolean;
  /** Whose initial the avatar shows. Null for a guest, who gets a person icon. */
  account: MenuAccount | null;
  viewportZoom: number;
  hasSelection: boolean;
}

export function InspectorTopbar({
  setIsModalOpen,
  setActiveTab,
  canShare,
  account,
  viewportZoom,
  hasSelection,
}: InspectorTopbarProps) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const zoomButton = useRef<HTMLButtonElement>(null);
  const setEditorState = useEditorStore((state) => state.setEditorState);
  const isPreviewMode = useEditorStore((state) => state.isPreviewMode);
  const setPreviewMode = useEditorStore((state) => state.setPreviewMode);

  const zoomPresets = [25, 50, 75, 100, 150, 200];

  const handleZoomIn = () => {
    const nextZoom = Math.max(10, Math.min(500, viewportZoom + 10));
    setEditorState({ viewportZoom: nextZoom });
  };

  const handleZoomOut = () => {
    const nextZoom = Math.max(10, Math.min(500, viewportZoom - 10));
    setEditorState({ viewportZoom: nextZoom });
  };

  const triggerCenterOnObject = () => {
    if (!hasSelection) return;
    window.dispatchEvent(new CustomEvent("libre3d-center-on-selected"));
    setDropdownOpen(false);
  };

  const triggerOrientToObject = () => {
    if (!hasSelection) return;
    window.dispatchEvent(new CustomEvent("libre3d-orientate-to-selected"));
    setDropdownOpen(false);
  };

  // Escape closes the menu and puts the keyboard back on its button.
  const handleMenuKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !dropdownOpen) return;
    event.stopPropagation();
    setDropdownOpen(false);
    zoomButton.current?.focus();
  };

  const initial = account?.email?.trim().charAt(0).toUpperCase();
  const avatarLabel = account ? `Signed in${account.email ? ` as ${account.email}` : ""}` : "Guest";

  return (
    <div className="topbar">
      <div className="topbar-left">
        <div className="avatar" role="img" aria-label={avatarLabel} title={avatarLabel}>
          {initial || <i className="ti ti-user" aria-hidden="true"></i>}
        </div>
        <div className="zoom-menu-wrap" onKeyDown={handleMenuKeyDown}>
          <button
            ref={zoomButton}
            type="button"
            className="viewport-pill"
            aria-label={`Zoom: ${viewportZoom}%`}
            aria-expanded={dropdownOpen}
            onClick={() => setDropdownOpen(!dropdownOpen)}
          >
            <span>{viewportZoom}%</span>
            <i className="ti ti-chevron-down" aria-hidden="true"></i>
          </button>
          {dropdownOpen && (
            <>
              <div className="zoom-menu-overlay" onClick={() => setDropdownOpen(false)} />
              <div className="zoom-menu">
                {zoomPresets.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="hamburger-dropdown-btn"
                    aria-current={viewportZoom === preset}
                    onClick={() => {
                      setEditorState({ viewportZoom: preset });
                      setDropdownOpen(false);
                    }}
                  >
                    {preset}%
                  </button>
                ))}
                <div className="zoom-menu-divider" />
                <button type="button" className="hamburger-dropdown-btn" onClick={handleZoomIn}>
                  <span>Zoom In</span>
                  <span className="hamburger-dropdown-shortcut">Ctrl + =</span>
                </button>
                <button type="button" className="hamburger-dropdown-btn" onClick={handleZoomOut}>
                  <span>Zoom Out</span>
                  <span className="hamburger-dropdown-shortcut">Ctrl + -</span>
                </button>
                <div className="zoom-menu-divider" />
                <button type="button" className="hamburger-dropdown-btn" disabled={!hasSelection} onClick={triggerCenterOnObject}>
                  <span>
                    <i className="ti ti-focus-2" aria-hidden="true"></i>
                    Center on Object
                  </span>
                  <span className="hamburger-dropdown-shortcut">F</span>
                </button>
                <button type="button" className="hamburger-dropdown-btn" disabled={!hasSelection} onClick={triggerOrientToObject}>
                  <span>
                    <i className="ti ti-compass" aria-hidden="true"></i>
                    Orient to Object
                  </span>
                  <span className="hamburger-dropdown-shortcut">F</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      <div className="topbar-right">
        <button
          className={`btn-chip ${isPreviewMode ? "stop-btn" : "play-btn"}`}
          onClick={() => setPreviewMode(!isPreviewMode)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "4px",
            background: isPreviewMode ? "var(--bg-danger, #ef4444)" : "var(--brand-primary, #10b981)",
            color: "#fff",
            border: "none",
          }}
        >
          <i className={isPreviewMode ? "ti ti-player-stop" : "ti ti-player-play"} style={{ fontSize: "12px" }}></i>
          <span>{isPreviewMode ? "Stop" : "Play"}</span>
        </button>
        <HelpMenu />
        {canShare && (
          <button
            className="btn-chip"
            disabled={isPreviewMode}
            onClick={() => {
              setActiveTab("share");
              setIsModalOpen(true);
            }}
          >
            Share
          </button>
        )}
        <button
          className="btn-chip primary"
          disabled={isPreviewMode}
          onClick={() => {
            setActiveTab("export");
            setIsModalOpen(true);
          }}
        >
          Export
        </button>
      </div>
    </div>
  );
}
