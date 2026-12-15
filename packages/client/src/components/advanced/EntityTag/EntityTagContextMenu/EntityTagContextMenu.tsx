import { FloatingPortal, autoUpdate, flip, offset, shift, useFloating } from "@floating-ui/react";
import { EntityEnums } from "@inkvisitor/shared/enums";
import { IBookmarkFolder, IEntity } from "@inkvisitor/shared/types";
import { config, useSpring } from "@react-spring/web";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import api from "api";
import { BookmarkFolderModal } from "components/advanced/BookmarkFolderModal/BookmarkFolderModal";
import { CBookmarkFolder } from "constructors";
import {
  IcoCaretRight,
  IcoCardText,
  IcoClipboard,
  IcoCopy,
  IcoEdit,
  IcoFolder,
  IcoFolderOutline,
  IcoListTree,
  IcoPlus,
  IcoStar,
  IcoUnlink,
} from "Theme/icons";
import { useBookmarksQuery } from "hooks/react-query";
import { useDetailPanelReveal, useSearchParams } from "hooks";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { toast } from "react-toastify";
import { setDetailBoxState } from "redux/features/layout/mainPage/detailBoxStateSlice";
import { setSecondPanelExpanded } from "redux/features/layout/mainPage/secondPanelExpandedSlice";
import { setTreeInitialized } from "redux/features/territoryTree/treeInitializeSlice";
import { useAppDispatch, useAppSelector } from "redux/hooks";
import { DetailBoxState } from "types";
import { toStoredBookmarkFolders } from "utils/bookmarkFolders";
import { getEntityLabel, getShortLabelByLetterCount } from "utils/utils";
import {
  StyledCheckGlyph,
  StyledEmptyNote,
  StyledItemIcon,
  StyledItemLabel,
  StyledItemCount,
  StyledItemTrailing,
  StyledMenuDivider,
  StyledMenuFloating,
  StyledMenuGroup,
  StyledMenuHeader,
  StyledMenuHeaderLabel,
  StyledMenuItem,
} from "./EntityTagContextMenuStyles";

const ICON_SIZE = 13;
// the annotator's own context menu marks a toggled-on row with this glyph
const CHECK_GLYPH = "\u2713";
// the pointer needs time to cross the gap between the row and the submenu
const SUBMENU_CLOSE_DELAY = 150;

interface EntityTagContextMenu {
  entity: IEntity;
  /** viewport coordinates of the click that opened the menu */
  position: { x: number; y: number };
  onClose: () => void;
  onUnlink?: () => void;
  unlinkLabel?: string;
}
export const EntityTagContextMenu: React.FC<EntityTagContextMenu> = ({
  entity,
  position,
  onClose,
  onUnlink,
  unlinkLabel = "unlink entity",
}) => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const detailBoxState: DetailBoxState = useAppSelector(
    (state) => state.layout.mainPage.detailBoxState,
  );
  const {
    territoryId,
    setTerritoryId,
    setStatementId,
    detailIdArray,
    selectedDetailId,
    promoteDetailId,
  } = useSearchParams();
  const { revealEditor, revealDetail } = useDetailPanelReveal();

  const entityLabel = useMemo(() => getEntityLabel(entity), [entity]);

  const [submenuOpen, setSubmenuOpen] = useState(false);
  const submenuCloseTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // the new folder modal replaces the menus, and the menu stays mounted until it closes
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");

  const menu = useFloating({
    placement: "right-start",
    middleware: [offset(2), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });
  const submenu = useFloating({
    placement: "right-start",
    middleware: [offset(4), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
  });

  // the menu hangs off the cursor, which is a point rather than an element
  useEffect(() => {
    menu.refs.setPositionReference({
      getBoundingClientRect: () => ({
        width: 0,
        height: 0,
        x: position.x,
        y: position.y,
        top: position.y,
        bottom: position.y,
        left: position.x,
        right: position.x,
      }),
    });
  }, [position.x, position.y, menu.refs]);

  useEffect(() => {
    // the modal handles its own Escape and closing clicks
    if (creatingFolder) {
      return;
    }
    const isInsideMenu = (target: Node) =>
      Boolean(menu.refs.floating.current?.contains(target)) ||
      Boolean(submenu.refs.floating.current?.contains(target));

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    const handlePointerDown = (e: PointerEvent) => {
      if (!isInsideMenu(e.target as Node)) {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    // capture phase: a tag that stops the event still has to close the menu
    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("resize", onClose);
    // boxes scroll in their own containers and those events do not bubble
    window.addEventListener("scroll", onClose, true);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", onClose, true);
    };
  }, [onClose, menu.refs, submenu.refs, creatingFolder]);

  useEffect(() => {
    return () => clearTimeout(submenuCloseTimeout.current);
  }, []);

  const animatedMount = useSpring({
    from: { opacity: 0 },
    to: { opacity: 1 },
    config: config.stiff,
  });

  const { data: bookmarkFolders } = useBookmarksQuery();

  // the toast lives in these callbacks rather than in mutate()'s: closing the
  // menu unmounts this component, and react-query drops mutate()'s callbacks
  // with it, while these still run. A failed write is reported by the api
  // error toast.
  const changeBookmarksMutation = useMutation({
    mutationFn: async ({ bookmarks }: { bookmarks: IBookmarkFolder[]; doneMessage: string }) =>
      await api.usersUpdate("me", { bookmarks }),
    onSuccess: (_data, { doneMessage }) => {
      toast.info(doneMessage);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["bookmarks"] });
    },
  });

  const bookmarkedInCount = useMemo(
    () =>
      (bookmarkFolders ?? []).filter((folder) =>
        folder.entities.some((bookmarked) => bookmarked.id === entity.id),
      ).length,
    [bookmarkFolders, entity.id],
  );

  const toggleBookmark = (folderId: string) => {
    if (!bookmarkFolders) {
      return;
    }
    const folders = toStoredBookmarkFolders(bookmarkFolders);
    const target = folders.find((folder) => folder.id === folderId);
    if (!target) {
      return;
    }

    const wasBookmarked = target.entityIds.includes(entity.id);
    target.entityIds = wasBookmarked
      ? target.entityIds.filter((id) => id !== entity.id)
      : [...target.entityIds, entity.id];

    changeBookmarksMutation.mutate({
      bookmarks: folders,
      doneMessage: wasBookmarked
        ? `removed from [${target.name}]`
        : `bookmarked in [${target.name}]`,
    });
    onClose();
  };

  const trimmedFolderName = newFolderName.trim();
  const newFolderNameIsValid =
    trimmedFolderName !== "" &&
    !(bookmarkFolders ?? []).some((folder) => folder.name === trimmedFolderName);

  const startCreatingFolder = () => {
    clearTimeout(submenuCloseTimeout.current);
    setSubmenuOpen(false);
    setCreatingFolder(true);
  };

  // the new folder starts with the entity the menu was opened on
  const createFolder = () => {
    if (!bookmarkFolders || !newFolderNameIsValid) {
      return;
    }
    const newFolder = CBookmarkFolder(trimmedFolderName);
    newFolder.entityIds = [entity.id];
    changeBookmarksMutation.mutate({
      bookmarks: [...toStoredBookmarkFolders(bookmarkFolders), newFolder],
      doneMessage: `bookmarked in new folder [${trimmedFolderName}]`,
    });
    onClose();
  };

  const hasDetailPanel = location.pathname === "/" || location.pathname === "/explorer";

  // the detail tabs are shared across pages, but the box holding them is part
  // of the main page layout
  const expandDetailPanel = () => {
    if (location.pathname !== "/") {
      return;
    }
    dispatch(setSecondPanelExpanded(true));
    if (detailBoxState === DetailBoxState.Minimized) {
      dispatch(setDetailBoxState(DetailBoxState.Normal));
    }
  };

  const openInDetail = () => {
    promoteDetailId(entity.id);
    expandDetailPanel();
    revealDetail();
    onClose();
  };

  const isStatement = entity.class === EntityEnums.Class.Statement;
  const isStatementTemplate = isStatement && !!entity.isTemplate;

  // a statement template carries no territory, and every other class is reached
  // through the entities it is used in rather than a place in the tree
  const targetTerritoryId: string | undefined =
    entity.class === EntityEnums.Class.Territory
      ? entity.id
      : isStatement && !entity.isTemplate
        ? entity.data?.territory?.territoryId
        : undefined;

  // the editor shows whichever statement is selected inside the opened
  // territory, so a statement needs both ids set; a statement template opens
  // next to whichever territory is already open
  const goToTerritory = () => {
    if (!targetTerritoryId && !isStatementTemplate) {
      return;
    }
    const statementToSelect = isStatement ? entity.id : undefined;

    // the tree unfolds the path to the selected territory only while uninitialized
    if (targetTerritoryId) {
      dispatch(setTreeInitialized(false));
    }

    if (location.pathname === "/") {
      if (targetTerritoryId) {
        setTerritoryId(targetTerritoryId);
      }
      if (statementToSelect) {
        setStatementId(statementToSelect);
      }
      onClose();
      return;
    }

    // the hash carries the whole main page state, so the detail tabs open on
    // this page have to be written into it to survive the route change
    const params = new URLSearchParams();
    const territoryToOpen = targetTerritoryId ?? territoryId;
    if (territoryToOpen) {
      params.set("territory", territoryToOpen);
    }
    if (statementToSelect) {
      params.set("statement", statementToSelect);
    }
    if (detailIdArray.length > 0) {
      params.set("detail", detailIdArray.join(","));
    }
    if (selectedDetailId) {
      params.set("selectedDetail", selectedDetailId);
    }
    navigate({ pathname: "/", hash: params.toString() });
    onClose();
  };

  // The explorer is never left for the main page: a statement opens in the
  // explorer's own editor, templates included, and a territory has no tree to
  // open in there.
  const isExplorer = location.pathname === "/explorer";
  const opensEditorInPlace = isStatement && isExplorer;

  const openStatementInEditor = () => {
    setStatementId(entity.id);
    revealEditor();
    onClose();
  };

  const copyToClipboard = (value: string, what: string) => {
    navigator.clipboard.writeText(value);
    toast.info(`${what} [${getShortLabelByLetterCount(value, 200)}] copied to clipboard`);
    onClose();
  };

  const openSubmenu = useCallback(() => {
    clearTimeout(submenuCloseTimeout.current);
    setSubmenuOpen(true);
  }, []);

  const scheduleSubmenuClose = useCallback(() => {
    clearTimeout(submenuCloseTimeout.current);
    submenuCloseTimeout.current = setTimeout(() => setSubmenuOpen(false), SUBMENU_CLOSE_DELAY);
  }, []);

  const renderItem = (
    key: string,
    label: string,
    icon: React.ReactNode,
    onClick: () => void,
    color?: "danger",
  ) => (
    <StyledMenuItem key={key} $color={color} onClick={onClick} onMouseEnter={scheduleSubmenuClose}>
      <StyledItemIcon>{icon}</StyledItemIcon>
      <StyledItemLabel>{label}</StyledItemLabel>
    </StyledMenuItem>
  );

  const navigationItems = [
    // only the main page and the explorer mount a detail box to open into
    hasDetailPanel &&
      renderItem("detail", "Open in detail", <IcoCardText size={ICON_SIZE} />, openInDetail),
    (isExplorer ? opensEditorInPlace : targetTerritoryId || isStatementTemplate) &&
      renderItem(
        "territory",
        isStatement ? "Open statement in editor" : "Go to territory",
        isStatement ? <IcoEdit size={ICON_SIZE} /> : <IcoListTree size={ICON_SIZE} />,
        opensEditorInPlace ? openStatementInEditor : goToTerritory,
      ),
  ].filter(Boolean);

  return (
    <>
      {/* tags are rendered inside modals too, so the menu portals to the body and
          sits above the modal layer rather than inside the clipped page content */}
      {!creatingFolder && (
        <FloatingPortal>
          <StyledMenuFloating ref={menu.refs.setFloating} style={menu.floatingStyles}>
            <StyledMenuGroup
              style={animatedMount}
              onContextMenu={(e: React.MouseEvent) => e.preventDefault()}
            >
              <StyledMenuHeader>
                <StyledMenuHeaderLabel>{entityLabel}</StyledMenuHeaderLabel>
              </StyledMenuHeader>
              <StyledMenuDivider />

              {navigationItems.length > 0 && (
                <>
                  {navigationItems}
                  <StyledMenuDivider />
                </>
              )}

              {renderItem("copy-label", "Copy label", <IcoCopy size={ICON_SIZE} />, () =>
                copyToClipboard(entityLabel, "label"),
              )}
              {renderItem("copy-id", "Copy ID", <IcoClipboard size={ICON_SIZE} />, () =>
                copyToClipboard(entity.id, "id"),
              )}

              <StyledMenuDivider />

              <StyledMenuItem
                key="bookmarks"
                ref={submenu.refs.setReference}
                onMouseEnter={openSubmenu}
                onMouseLeave={scheduleSubmenuClose}
                onClick={openSubmenu}
              >
                <StyledItemIcon>
                  <IcoStar size={ICON_SIZE} />
                </StyledItemIcon>
                <StyledItemLabel>Bookmarks</StyledItemLabel>
                <StyledItemTrailing>
                  {bookmarkedInCount > 0 && <StyledItemCount>{bookmarkedInCount}</StyledItemCount>}
                  <IcoCaretRight size={ICON_SIZE + 3} />
                </StyledItemTrailing>
              </StyledMenuItem>

              {onUnlink && (
                <>
                  <StyledMenuDivider />
                  {renderItem(
                    "unlink",
                    unlinkLabel,
                    <IcoUnlink size={ICON_SIZE} />,
                    () => {
                      onUnlink();
                      onClose();
                    },
                    "danger",
                  )}
                </>
              )}
            </StyledMenuGroup>
          </StyledMenuFloating>
        </FloatingPortal>
      )}

      {submenuOpen && (
        <FloatingPortal>
          <StyledMenuFloating
            ref={submenu.refs.setFloating}
            style={submenu.floatingStyles}
            $submenu
          >
            <StyledMenuGroup
              onMouseEnter={openSubmenu}
              onMouseLeave={scheduleSubmenuClose}
              onContextMenu={(e: React.MouseEvent) => e.preventDefault()}
            >
              {bookmarkFolders && bookmarkFolders.length > 0 ? (
                bookmarkFolders.map((folder) => {
                  const isBookmarked = folder.entities.some(
                    (bookmarked) => bookmarked.id === entity.id,
                  );
                  return (
                    <StyledMenuItem key={folder.id} onClick={() => toggleBookmark(folder.id)}>
                      <StyledItemIcon>
                        {folder.entities.length > 0 ? (
                          <IcoFolder size={ICON_SIZE} />
                        ) : (
                          <IcoFolderOutline size={ICON_SIZE} />
                        )}
                      </StyledItemIcon>
                      <StyledItemLabel>{folder.name}</StyledItemLabel>
                      {isBookmarked && (
                        <StyledItemTrailing>
                          <StyledCheckGlyph>{CHECK_GLYPH}</StyledCheckGlyph>
                        </StyledItemTrailing>
                      )}
                    </StyledMenuItem>
                  );
                })
              ) : (
                <StyledEmptyNote>no bookmark folders yet</StyledEmptyNote>
              )}
              <StyledMenuDivider />
              <StyledMenuItem onClick={startCreatingFolder}>
                <StyledItemIcon>
                  <IcoPlus size={ICON_SIZE} />
                </StyledItemIcon>
                <StyledItemLabel>New folder</StyledItemLabel>
              </StyledMenuItem>
            </StyledMenuGroup>
          </StyledMenuFloating>
        </FloatingPortal>
      )}

      <BookmarkFolderModal
        showModal={creatingFolder}
        title="New Bookmark folder"
        submitLabel="Create and bookmark"
        name={newFolderName}
        onNameChange={setNewFolderName}
        isValid={newFolderNameIsValid}
        onSubmit={createFolder}
        onClose={onClose}
      />
    </>
  );
};
