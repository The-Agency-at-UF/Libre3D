import { shareUrlFor } from "../utils/navigation";
import { PlaySettingsPanel } from "./PlaySettingsPanel";

export interface ExportModalProps {
  isModalOpen: boolean;
  setIsModalOpen: (open: boolean) => void;
  activeTab: "export" | "share";
  setActiveTab: (tab: "export" | "share") => void;
  isExporting: boolean;
  isPublishing: boolean;
  /** False hides the Share Scene tab (a guest's scene isn't in the cloud). */
  canShare: boolean;
  /** The scene's publish ID once it's published; its share link is shown and can be copied. */
  publishId: string | null;
  isCopied: boolean;
  setIsCopied: (copied: boolean) => void;
  handleExportAsset: () => Promise<void>;
  /** The scene as a `.libre3d` file, which can be dropped on the editor to open it again. */
  handleDownloadSceneFile: () => void;
  handlePublishLink: () => Promise<void>;
}

export function ExportModal({
  isModalOpen,
  setIsModalOpen,
  activeTab,
  setActiveTab,
  isExporting,
  isPublishing,
  canShare,
  publishId,
  isCopied,
  setIsCopied,
  handleExportAsset,
  handleDownloadSceneFile,
  handlePublishLink,
}: ExportModalProps) {
  if (!isModalOpen) return null;

  const shareUrl = publishId ? shareUrlFor(publishId) : null;

  return (
    // A native dialog, so the browser moves focus in, keeps Tab inside, and hears Escape.
    <dialog
      ref={(dialog) => {
        if (dialog && !dialog.open) dialog.showModal();
      }}
      className="editor-modal-backdrop"
      aria-labelledby="modal-dialog-title"
      onClick={() => setIsModalOpen(false)}
      onCancel={(event) => {
        event.preventDefault();
        setIsModalOpen(false);
      }}
    >
      <section
        className="editor-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-tabs">
          <button
            className={`modal-tab-btn ${activeTab === "export" ? "active" : ""}`}
            type="button"
            onClick={() => setActiveTab("export")}
          >
            Export Asset
          </button>
          {canShare && (
            <button
              className={`modal-tab-btn ${activeTab === "share" ? "active" : ""}`}
              type="button"
              onClick={() => setActiveTab("share")}
            >
              Share Scene
            </button>
          )}
        </div>

        {activeTab === "export" || !canShare ? (
          <div className="modal-tab-content">
            <h2 className="editor-modal-title" id="modal-dialog-title">
              Export Scene Options
            </h2>
            <p className="editor-modal-copy">
              Download the scene as a standard 3D asset, or as a Libre3D scene file you can drop back on the editor to keep editing.
            </p>
            <div className="modal-export-actions">
              <button
                className="editor-action editor-action--primary"
                type="button"
                onClick={handleExportAsset}
                disabled={isExporting}
              >
                {isExporting ? "Exporting GLB..." : "Download 3D Asset (.glb)"}
              </button>
              <button
                className="editor-action"
                type="button"
                onClick={handleDownloadSceneFile}
              >
                Download Scene (.libre3d)
              </button>
            </div>
          </div>
        ) : (
          <div className="modal-tab-content">
            <h2 className="editor-modal-title" id="modal-dialog-title">
              Publish to the Cloud
            </h2>
            <p className="editor-modal-copy">
              Upload your scene to generate a shareable, interactive public view page.
            </p>
            <div className="modal-share-actions">
              <button
                className="editor-action editor-action--publish"
                type="button"
                onClick={handlePublishLink}
                disabled={isPublishing}
              >
                {isPublishing ? "Publishing..." : publishId ? "Update Published Scene" : "Publish Scene to Cloud"}
              </button>

              {shareUrl ? (
                <div className="share-url-container">
                  <input
                    className="share-url-input"
                    type="text"
                    readOnly
                    value={shareUrl}
                  />
                  <button
                    className="editor-action copy-btn"
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(shareUrl)
                        .then(() => {
                          setIsCopied(true);
                          setTimeout(() => setIsCopied(false), 2000);
                        })
                        .catch((err) => {
                          console.error("Failed to copy", err);
                        });
                    }}
                  >
                    {isCopied ? "Copied!" : "Copy Link"}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        )}

        {/* Under both tabs: it goes with the share link and the .libre3d file alike. */}
        <PlaySettingsPanel />

        <div className="editor-modal-actions">
          <button
            className="editor-action"
            type="button"
            onClick={() => setIsModalOpen(false)}
          >
            Close
          </button>
        </div>
      </section>
    </dialog>
  );
}
