import {
  FloatingPortal,
  autoUpdate,
  flip,
  hide,
  offset,
  shift,
  size,
  useDismiss,
  useFloating,
  useInteractions,
} from "@floating-ui/react";
import { dropdownWildCard } from "@inkvisitor/shared/dictionaries/entity";
import { EntityEnums } from "@inkvisitor/shared/enums";
import { IEntity, IUserOptions } from "@inkvisitor/shared/types";
import { MIN_LABEL_LENGTH_MESSAGE, scrollOverscanCount } from "Theme/constants";
import { ThemeColor } from "Theme/theme";
import { IconButton, Input, Loader, TemplateActionModal, TypeBar } from "components";
import Dropdown from "components/advanced";
import { useTheme } from "hooks";
import useKeypress from "hooks/useKeyPress";
import React, { useEffect, useRef, useState } from "react";
import { DropTargetMonitor, useDrop } from "react-dnd";
import { toast } from "react-toastify";
import { List } from "react-window";
import {
  EntityColors,
  EntityDragItem,
  EntitySingleDropdownItem,
  EntitySuggestion,
  ItemTypes,
  SuggesterItemToCreate,
} from "types";
import { SuggesterKeyPress } from "./SuggesterKeyPress";
import {
  StyledAiOutlineWarning,
  StyledContextNote,
  StyledEmptyCategory,
  StyledPasteRow,
  StyledInputWrapper,
  StyledRelativePosition,
  StyledRightContentDivider,
  StyledSuggester,
  StyledSuggesterList,
  StyledSuggesterWrap,
  SuggesterHidden,
} from "./SuggesterStyles";
import { SuggestionRowEntityItemData, SuggestionRowEntityRow } from "./SuggestionRow/SuggestionRow";
import { useListedSuggestions } from "./useListedSuggestions";
import { IcoClipboard, IcoMinus, IcoPlusBold } from "Theme/icons";

// suggestion labels get at least this much room (tenths of rem, as `inputWidth`)
// even when the input itself is narrow; the list floats in a portal, so it is
// free to overhang the input and its container
const SUGGESTION_LIST_MIN_WIDTH = 320;

// px; the type bar is all that separates the class box from the input
const TYPE_BAR_WIDTH = 5;

// set by the size middleware on the floating list to the room left in the
// boundary; the rows inside cap their height with it
const AVAILABLE_HEIGHT_VAR = "--suggester-available-height";

interface Suggester {
  marginTop?: boolean;
  suggestions: EntitySuggestion[];
  // listed above the search hits, which leave out the entities listed here; the
  // list grows by their rows, so the search hits keep their usual height
  prioritySuggestions?: EntitySuggestion[];
  placeholder?: string; // text to display when typed === ""
  typed: string; // input value
  category: EntityEnums.Class | EntityEnums.Extension.Any; // selected category
  categories: EntitySingleDropdownItem[]; // all possible categories
  disabled?: boolean; // todo not implemented yet
  inputWidth?: number | "full";
  // Caps the overall width, in the same tenths-of-rem unit as `inputWidth` -
  // useful with inputWidth="full", where the suggester follows its container.
  maxWidth?: number;
  // Explicit width for the suggestions dropdown. When unset the list matches the
  // measured input width, but never goes below SUGGESTION_LIST_MIN_WIDTH.
  suggestionListWidth?: number;
  disableCreate?: boolean;
  // shows the create button disabled, with this as its tooltip, and keeps
  // Enter from creating; picking from the search still works
  createBlockedReason?: string;
  disableButtons?: boolean;
  isFetching?: boolean;

  preSuggestions?: EntitySuggestion[];
  // A right click into the empty input opens this list in place of the
  // pre-suggestions; undefined while it loads. onContextOpen tells the parent
  // to load it, and without it the browser's own menu opens.
  contextSuggestions?: EntitySuggestion[];
  contextEmptyNote?: string;
  onContextOpen?: () => void;

  // events
  onType: (newType: string) => void;
  onChangeCategory: (selectedOption: EntityEnums.Class | EntityEnums.Extension.Any) => void;
  onCreate: (item: SuggesterItemToCreate) => void;
  onPick: (entity: IEntity, instantiateTemplate?: boolean) => void;
  onDrop: (item: EntityDragItem, instantiateTemplate?: boolean) => void;
  onHover: (item: EntityDragItem) => void;
  onCancel: () => void;
  cleanOnSelect?: boolean;
  isWrongDropCategory?: boolean;
  isInsideTemplate: boolean;
  territoryParentId?: string;
  userOptions?: IUserOptions;
  autoFocus?: boolean;
  autoFocusInput?: boolean;
  disableEnter?: boolean;
  disableWildCard?: boolean;

  showCreateModal: boolean;
  setShowCreateModal: React.Dispatch<React.SetStateAction<boolean>>;
  alwaysShowCreateModal?: boolean;
  button?: React.ReactNode;
  disableTemplateInstantiation?: boolean;
  isHidden?: boolean;
  // Optional: allow parent to inject a dropped item (e.g., from a minified wrapper)
  externalDroppedItem?: EntityDragItem | null;
  onConsumeExternalDrop?: () => void;
  onEmptyAddButtonClick?: () => void;
  clearableInput?: boolean;
  // rendered inside the input's trailing slot (only when disableCreate is set,
  // where the create button would otherwise sit)
  rightContent?: React.ReactNode;
  // notifies the parent when the input gains/loses focus (e.g. the annotator
  // highlights the elvl group while the suggester is focused)
  onFocusChange?: (isFocused: boolean) => void;
}

const PASTE_PREVIEW_LENGTH = 30;

/** clipboard text as one line, the way the input holds it */
const singleLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** the paste row's label, quoting the start of the clipboard text when it is known */
const pasteLabel = (preview?: string): string => {
  if (!preview) {
    return "paste";
  }
  const shown =
    preview.length > PASTE_PREVIEW_LENGTH ? `${preview.slice(0, PASTE_PREVIEW_LENGTH)}…` : preview;
  return `paste "${shown}"`;
};

/**
 * The clipboard text without prompting, which only Chromium allows once the
 * page holds the clipboard-read permission; undefined wherever reading it would
 * ask the user (Firefox and Safari always do)
 */
const previewClipboard = async (): Promise<string | undefined> => {
  try {
    const permission = await navigator.permissions.query({
      name: "clipboard-read" as PermissionName,
    });
    if (permission.state !== "granted") {
      return undefined;
    }
    return singleLine(await navigator.clipboard.readText());
  } catch {
    return undefined;
  }
};

export const Suggester: React.FC<Suggester> = ({
  marginTop = false,
  suggestions = [],
  prioritySuggestions = [],
  placeholder = "",
  typed,
  category,
  categories,
  disabled,
  inputWidth = 100,
  maxWidth,
  suggestionListWidth,
  disableCreate = false,
  createBlockedReason,
  disableButtons = false,

  preSuggestions,
  contextSuggestions,
  contextEmptyNote = "nothing to list",
  onContextOpen,

  // events
  onType,
  onChangeCategory,
  onCreate,
  onPick,
  onDrop,
  onHover,
  onCancel,
  isFetching,
  isWrongDropCategory,
  isInsideTemplate = false,
  territoryParentId,

  userOptions,
  autoFocus,
  autoFocusInput,
  disableEnter,
  disableWildCard,

  showCreateModal,
  setShowCreateModal,
  alwaysShowCreateModal,
  button,
  disableTemplateInstantiation = false,
  isHidden = false,
  externalDroppedItem,
  onConsumeExternalDrop,
  onEmptyAddButtonClick,
  clearableInput = true,
  rightContent,
  onFocusChange,
}) => {
  const [selected, setSelected] = useState(-1);
  const [isContextOpen, setIsContextOpen] = useState(false);
  const contextListed = isContextOpen && typed.length === 0;
  // the clipboard text when the browser already lets the page read it, "" for
  // an empty clipboard, undefined when it can only be read on a click
  const [clipboardPreview, setClipboardPreview] = useState<string | undefined>(undefined);
  const [isFocused, setIsFocused] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isCategoryMenuOpen, setIsCategoryMenuOpen] = useState(false);
  const { listedSuggestions, listedPriorityCount } = useListedSuggestions(
    prioritySuggestions,
    suggestions,
    isFocused || isHovered,
    `${category} ${typed}`
  );

  // the input blurs on the mousedown that picks a row, so the right-click list
  // waits for the whole list to close, focus and hover gone
  useEffect(() => {
    if (!isFocused && !isHovered) {
      setIsContextOpen(false);
    }
  }, [isFocused, isHovered]);

  const [showTemplateModal, setShowTemplateModal] = useState(false);
  const [tempDropItem, setTempDropItem] = useState<EntityDragItem | false>(false);

  useKeypress(
    "Escape",
    () => {
      if (!showCreateModal && isFocused) {
        setIsContextOpen(false);
        onCancel();
      }
    },
    [showCreateModal, isFocused],
  );

  const wrapRef = useRef<HTMLDivElement>(null);

  // the list stays open while the input holds focus or the pointer is over it
  const closeList = () => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && wrapRef.current?.contains(focused)) focused.blur();
    setIsHovered(false);
  };
  const inputRef = useRef<HTMLDivElement>(null);
  const textInputRef = useRef<HTMLInputElement>(null);
  const [resultWidth, setResultWidth] = useState<number | undefined>(undefined);

  // measure the input width when focused, in tenths of rem like the other widths
  useEffect(() => {
    if (isFocused && inputRef.current) {
      const width = inputRef.current.getBoundingClientRect().width;
      const remPx = parseFloat(getComputedStyle(document.documentElement).fontSize);
      setResultWidth((width / remPx) * 10);
    }
  }, [isFocused]);

  // suggestionListWidth pins an exact width; otherwise the list follows the input
  // but keeps SUGGESTION_LIST_MIN_WIDTH, also before the input is measured
  const effectiveResultWidth =
    suggestionListWidth ?? Math.max(resultWidth ?? 0, SUGGESTION_LIST_MIN_WIDTH);

  const onTypeFn = (newType: string) => {
    setSelected(-1);
    setIsContextOpen(false);
    onType(newType);
  };

  const dropRef = useRef<HTMLDivElement>(null);

  const [{ isOver }, drop] = useDrop({
    accept: ItemTypes.TAG,
    drop: (item: EntityDragItem) => {
      if (!isWrongDropCategory) {
        if (!item.isTemplate) {
          onDrop(item);
        } else if (item.isTemplate && !isInsideTemplate) {
          onDrop(item, true);
        } else if (item.isTemplate && isInsideTemplate) {
          if (item.entityClass === EntityEnums.Class.Territory) {
            // this option is now unused - not allowed to add T template to S template
            onDrop(item);
            // TODO: notification why not instantiated - used because of missing parent
          } else {
            setTempDropItem(item);
            setShowTemplateModal(true);
          }
        }
      }
    },
    hover: (item: EntityDragItem) => {
      onHover && onHover(item);
    },
    collect: (monitor: DropTargetMonitor) => ({
      isOver: !!monitor.isOver(),
    }),
  });

  drop(dropRef);

  // Handle externally injected drop (e.g., drop on minified button)
  useEffect(() => {
    if (!externalDroppedItem) return;
    // First notify hover so parent can compute isWrongDropCategory
    onHover && onHover(externalDroppedItem);
    const handle = requestAnimationFrame(() => {
      if (!isWrongDropCategory) {
        if (!externalDroppedItem.isTemplate) {
          onDrop(externalDroppedItem);
        } else if (externalDroppedItem.isTemplate && !isInsideTemplate) {
          onDrop(externalDroppedItem, true);
        } else if (externalDroppedItem.isTemplate && isInsideTemplate) {
          if (externalDroppedItem.entityClass === EntityEnums.Class.Territory) {
            onDrop(externalDroppedItem);
          } else {
            setTempDropItem(externalDroppedItem);
            setShowTemplateModal(true);
          }
        }
      }
      onConsumeExternalDrop && onConsumeExternalDrop();
    });
    return () => cancelAnimationFrame(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalDroppedItem]);

  // the paste row stands in for the browser menu the right click replaces
  const handlePaste = async () => {
    try {
      const text = singleLine(await navigator.clipboard.readText());
      if (text) {
        onTypeFn(text);
      }
    } catch {
      toast.info("The browser did not allow reading the clipboard, paste with Ctrl+V");
    }
    textInputRef.current?.focus();
  };

  const handleEnterPress = () => {
    // Statements are created without a label, so allow triggering create with an
    // empty input; other classes still require at least one character.
    if (selected === -1 && (typed.length > 0 || category === EntityEnums.Class.Statement)) {
      if (!disableCreate && !createBlockedReason) {
        if (
          category === dropdownWildCard.value ||
          category === EntityEnums.Class.Statement ||
          category === EntityEnums.Class.Territory ||
          alwaysShowCreateModal
        ) {
          setShowCreateModal(true);
        } else {
          onCreate({
            label: typed.trim(),
            entityClass: category as EntityEnums.Class,
            language: false,
          });
        }
      }
    } else if (selected > -1) {
      // the list on screen, the one the arrow keys walk
      const listed = contextListed
        ? (contextSuggestions ?? [])
        : listedSuggestions.length || typed.length > 0
          ? listedSuggestions
          : (preSuggestions ?? []);
      const entity = listed[selected]?.entity;
      if (!disableEnter && entity) {
        if (entity.status !== EntityEnums.Status.Discouraged) {
          if (!entity.isTemplate) {
            onPick(entity);
          } else if (entity.isTemplate && !isInsideTemplate) {
            onPick(entity, true);
          } else if (entity.isTemplate && isInsideTemplate) {
            // TODO: open modal to ask use / duplicate
            // setTempDropItem(entity);
            setShowTemplateModal(true);
          }
        }
      }
    } else {
      toast.info(MIN_LABEL_LENGTH_MESSAGE);
    }
    setSelected(-1);
  };

  const handleAddBtnClick = () => {
    if (createBlockedReason) {
      return;
    }
    // Statements are created without a label, so allow triggering create with an
    // empty input; other classes still require at least one character.
    if (typed.length > 0 || category === EntityEnums.Class.Statement) {
      if (
        category === dropdownWildCard.value ||
        category === EntityEnums.Class.Statement ||
        category === EntityEnums.Class.Territory ||
        alwaysShowCreateModal
      ) {
        setShowCreateModal(true);
      } else {
        onCreate({
          label: typed.trim(),
          entityClass: category as EntityEnums.Class,
          language: false,
        });
      }
    } else {
      if (onEmptyAddButtonClick) {
        onEmptyAddButtonClick();
      } else {
        toast.info("Fill at least 1 character");
      }
    }
    setSelected(-1);
  };

  const renderEntitySuggestions = (suggestions: EntitySuggestion[], extraRows = 0) => {
    const rowHeight = 25;

    return (
      <List<SuggestionRowEntityItemData>
        rowProps={{ items: suggestions }}
        rowCount={suggestions.length}
        rowHeight={rowHeight}
        // until the size middleware first measures, the rows take their full height
        style={{
          maxHeight: `min(calc(20rem + ${extraRows * rowHeight}px), var(${AVAILABLE_HEIGHT_VAR}, 100vh))`,
        }}
        overscanCount={scrollOverscanCount}
        rowComponent={(props) => {
          return (
            <SuggestionRowEntityRow
              {...props}
              data={{ items: suggestions }}
              selected={selected}
              isInsideTemplate={isInsideTemplate}
              territoryParentId={territoryParentId}
              disableButtons={disableButtons}
              disableTemplateInstantiation={disableTemplateInstantiation}
              // a pick empties the input, which can list the pre-suggestions or
              // the priority rows again, so a click that picks a row closes the list
              onPick={(entity, instantiate) => {
                closeList();
                onPick(entity, instantiate);
              }}
            />
          );
        }}
      />
    );
  };

  const { refs, floatingStyles, middlewareData, isPositioned, context } = useFloating({
    open: isFocused || isHovered,
    // only the hover half can be dismissed; focus closes the list on blur
    onOpenChange: (open) => {
      if (!open) setIsHovered(false);
    },
    placement: "bottom-start",
    whileElementsMounted: autoUpdate,
    // near the right edge flip first tries bottom-end, aligning the list to the
    // input's right edge; shift slides it into view when neither alignment
    // fits, and size caps it to the room left in the boundary: #page-content,
    // which clips the list portaled into it, or the window on a page without one
    middleware: [
      offset(1),
      flip({ padding: 10 }),
      shift({ padding: 10 }),
      size({
        padding: 10,
        apply({ availableWidth, availableHeight, elements }) {
          elements.floating.style.maxWidth = `${Math.max(0, availableWidth)}px`;
          // only the rows scroll, so the cap goes to them; on the floating list
          // it would cut them off
          elements.floating.style.setProperty(
            AVAILABLE_HEIGHT_VAR,
            `${Math.max(0, availableHeight)}px`
          );
        },
      }),
      // how far the list starts left of the input, after flip and shift
      {
        name: "overhang",
        fn: ({ x, rects }) => ({ data: { left: rects.reference.x - x } }),
      },
      hide(),
    ],
  });

  // a press outside the input and the list closes a list that missed its
  // mouseleave; Escape is handled by useKeypress
  const dismiss = useDismiss(context, { escapeKey: false });
  const { getReferenceProps, getFloatingProps } = useInteractions([dismiss]);

  // isPositioned drops when the list closes, so data kept from its last open
  // cannot report the input as hidden before the list is positioned again
  const isListHidden = isPositioned && !!middlewareData.hide?.referenceHidden;

  // a list moved left past the type bar covers the spot where the class menu
  // opens, so it gives way while that menu is open
  const isListOverCategory = (middlewareData.overhang?.left ?? 0) > TYPE_BAR_WIDTH;
  const isListUnderCategoryMenu = isCategoryMenuOpen && isListOverCategory;

  // an input scrolled out of view closes its list; clicking the input reopens it
  useEffect(() => {
    if (!isListHidden) return;
    closeList();
  }, [isListHidden]);

  const theme = useTheme();

  // Entity class drives the control's identity: the selected class colour tints
  // the focus/hover ring and the create button, so the whole suggester announces
  // which class you are searching/creating. Falls back to info for the wildcard.
  const entityColorKey = EntityColors[category]?.color;
  const accentColorKey: keyof ThemeColor =
    entityColorKey && entityColorKey !== "white" ? entityColorKey : "info";
  const PALE_ENTITY_COLORS: string[] = ["white", "entityB"];
  const buttonColorKey: keyof ThemeColor =
    entityColorKey && !PALE_ENTITY_COLORS.includes(entityColorKey) ? entityColorKey : "primary";

  if (isHidden) {
    return <SuggesterHidden />;
  }

  // The create button now lives inside the input (as rightContent) instead of a
  // separate trailing segment. Reserve its footprint in the input width so the
  // typing area stays as roomy as before and the suggester keeps its overall size.
  const CREATE_BUTTON_WIDTH = 25;
  // The category dropdown is narrower when only one class is available (26 vs 33,
  // see its width prop below), so single-class suggesters would end up narrower
  // overall than multi-class ones for the same inputWidth. Add this back to the
  // input width in the single-class case so the overall width stays consistent
  // regardless of class count. Finetune this value.
  const SINGLE_CLASS_WIDTH_COMPENSATION = 7;
  const effectiveInputWidth =
    typeof inputWidth === "number"
      ? inputWidth +
        (disableCreate ? 0 : CREATE_BUTTON_WIDTH) +
        (categories.length > 1 ? 0 : SINGLE_CLASS_WIDTH_COMPENSATION)
      : inputWidth;

  const dropdownOptions = disableWildCard ? [...categories] : [dropdownWildCard, ...categories];
  const categoryBoxWidth = categories.length > 1 ? 33 : 26;
  // an edge that constrains the target to no class at all leaves the caller with
  // nothing real to pass as the category, so it falls back to a placeholder
  // class; naming that class in the control or the type bar would claim a
  // choice the user cannot make here
  const categoryIsOffered = dropdownOptions.some((option) => option.value === category);

  // The input draws the slot (and its divider next to the clear button) for any
  // rightContent it is handed, so the slot is only worth handing over when the
  // create button, the caller's own content or the fallback button fills it.
  const hasRightContent = !disableCreate || !!rightContent || !!button;

  return (
    // the wrap is necessary for flex to work and render the clear button properly
    <StyledSuggesterWrap
      ref={wrapRef}
      $fullWidth={inputWidth === "full"}
      $maxWidth={maxWidth}
    >
      {/* the drop ref covers the warning icon too - a pointer crossing onto it
          would otherwise leave the target, hide the icon, and land back on the
          target, flickering for as long as it hovers there */}
      <StyledSuggester
        ref={dropRef}
        $marginTop={marginTop}
        $fullWidth={inputWidth === "full"}
        $isFocused={isFocused}
      >
        <StyledInputWrapper
          $hasButton={!disableCreate}
          $isOver={isOver}
          $isFocused={isFocused}
          $accentColor={accentColorKey}
          $disabled={disabled}
        >
          {categoryIsOffered ? (
            <Dropdown.Single.Entity
              value={category}
              options={dropdownOptions}
              onChange={(option) => {
                onChangeCategory(option);
                // the class dropdown keeps focus after a pick, so typing and the
                // arrow keys would reach the class menu instead of the suggestions
                textInputRef.current?.focus();
              }}
              width={categoryBoxWidth}
              // the control is only wide enough for a single class letter, so a
              // worded fallback would spill over the type bar and the input
              placeholder=""
              onFocus={() => {
                setSelected(-1);
                setIsFocused(true);
              }}
              onBlur={() => setIsFocused(false)}
              onMenuOpenChange={setIsCategoryMenuOpen}
              disableTyping
              suggester
              disabled={disabled}
              autoFocus={categories.length > 1 && autoFocus && !autoFocusInput}
            />
          ) : (
            <StyledEmptyCategory $width={categoryBoxWidth}>
              <IcoMinus size={9} />
            </StyledEmptyCategory>
          )}
          <TypeBar
            entityLetter={category}
            color={categoryIsOffered ? undefined : "grey"}
            noMargin
            width={TYPE_BAR_WIDTH}
            dimColor={disabled}
          />

          <div
            ref={(node) => {
              refs.setReference(node);
              inputRef.current = node;
            }}
            style={{
              width: "100%",
            }}
            {...getReferenceProps({
              onContextMenu: (event) => {
                // with text in the input the browser's menu stays, for copy and paste
                if (!onContextOpen || disabled || typed.length > 0) return;
                event.preventDefault();
                setSelected(-1);
                setIsContextOpen(true);
                onContextOpen();
                textInputRef.current?.focus();
                setClipboardPreview(undefined);
                previewClipboard().then(setClipboardPreview);
              },
            })}
          >
            <Input
              inputRef={textInputRef}
              type="text"
              value={typed}
              onChangeFn={(newType: string) => onTypeFn(newType)}
              placeholder={placeholder}
              suggester
              changeOnType
              width={effectiveInputWidth}
              roundCorners={false}
              onFocus={() => {
                setIsFocused(true);
                onFocusChange && onFocusChange(true);
              }}
              onBlur={() => {
                // Comment this for debug
                setIsFocused(false);
                onFocusChange && onFocusChange(false);
                setSelected(-1);
              }}
              onEnterPressFn={handleEnterPress}
              autoFocus={(categories.length === 1 || autoFocusInput) && autoFocus}
              disabled={disabled}
              fullHeight
              clearable={clearableInput}
              rightContent={
                hasRightContent ? (
                  <>
                    {/* rightContent renders alongside the create button (e.g. the
                        annotator's elvl group); the button fallback only applies
                        when create is disabled and no rightContent is provided. */}
                    {rightContent ? rightContent : disableCreate ? button && button : null}
                    {!disableCreate && (
                      <>
                        {rightContent && <StyledRightContentDivider />}
                        <IconButton
                          icon={<IcoPlusBold />}
                          tooltipLabel={createBlockedReason ?? "create new entity"}
                          color={buttonColorKey}
                          noBackground
                          noBorder
                          onClick={() => {
                            handleAddBtnClick();
                          }}
                          disabled={disabled || !!createBlockedReason}
                        />
                      </>
                    )}
                  </>
                ) : undefined
              }
            />
          </div>
        </StyledInputWrapper>

        {isWrongDropCategory && isOver && (
          <StyledAiOutlineWarning size={22} color={theme.color.warning} />
        )}

        {(isFocused || isHovered) && (
          <FloatingPortal id="page-content">
            <StyledSuggesterList
              ref={refs.setFloating}
              // under the class menu the list is hidden, not unmounted, so it
              // keeps its scroll position; an out-of-view input closes it on the
              // next effect, and this covers the frame before
              $hidden={isListHidden || isListUnderCategoryMenu}
              data-suggester-portal="true"
              {...getFloatingProps({
                onMouseDown: (event) => {
                  // Prevent annotator click-away handlers from closing while interacting
                  // with the suggester dropdown rendered in a portal. (e.g. annotator highlight menu)
                  event.stopPropagation();
                },
                onMouseEnter: () => setIsHovered(true),
                onMouseLeave: () => setIsHovered(false),
              })}
              style={{
                ...floatingStyles,
              }}
            >
              {!contextListed && (listedSuggestions.length || (isFetching && isFocused)) ? (
                <>
                  <StyledRelativePosition $width={effectiveResultWidth}>
                    {renderEntitySuggestions(listedSuggestions, listedPriorityCount)}
                    <Loader size={30} show={isFetching} />
                  </StyledRelativePosition>
                  {/* the arrow keys belong to the class menu while it is open */}
                  {!isCategoryMenuOpen && (
                    <SuggesterKeyPress
                      onArrowDown={() => {
                        if (selected < listedSuggestions.length - 1) setSelected(selected + 1);
                      }}
                      onArrowUp={() => {
                        if (selected > -1) setSelected(selected - 1);
                      }}
                      dependencyArr={[selected]}
                    />
                  )}
                </>
              ) : null}

              {/* RIGHT-CLICK LIST */}
              {contextListed ? (
                <>
                  <StyledRelativePosition $width={effectiveResultWidth}>
                    {clipboardPreview !== "" && (
                      <StyledPasteRow type="button" onClick={handlePaste}>
                        <IcoClipboard size={12} />
                        {pasteLabel(clipboardPreview)}
                      </StyledPasteRow>
                    )}
                    {contextSuggestions?.length ? (
                      renderEntitySuggestions(contextSuggestions)
                    ) : contextSuggestions ? (
                      <StyledContextNote>{contextEmptyNote}</StyledContextNote>
                    ) : null}
                    <Loader size={30} show={!contextSuggestions} />
                  </StyledRelativePosition>
                  {!isCategoryMenuOpen && contextSuggestions && (
                    <SuggesterKeyPress
                      onArrowDown={() => {
                        if (selected < contextSuggestions.length - 1) setSelected(selected + 1);
                      }}
                      onArrowUp={() => {
                        if (selected > -1) setSelected(selected - 1);
                      }}
                      dependencyArr={[selected]}
                    />
                  )}
                </>
              ) : null}

              {/* PRE-SUGGESTIONS */}
              {!contextListed &&
              preSuggestions &&
              preSuggestions.length > 0 &&
              typed.length === 0 ? (
                <>
                  <StyledRelativePosition $width={effectiveResultWidth}>
                    {renderEntitySuggestions(preSuggestions)}
                    <Loader size={30} show={isFetching} />
                  </StyledRelativePosition>
                  {/* the arrow keys belong to the class menu while it is open */}
                  {!isCategoryMenuOpen && (
                    <SuggesterKeyPress
                      onArrowDown={() => {
                        if (selected < preSuggestions.length - 1) setSelected(selected + 1);
                      }}
                      onArrowUp={() => {
                        if (selected > -1) setSelected(selected - 1);
                      }}
                      dependencyArr={[selected]}
                    />
                  )}
                </>
              ) : null}
            </StyledSuggesterList>
          </FloatingPortal>
        )}
      </StyledSuggester>

      {showTemplateModal && (
        <TemplateActionModal
          onClose={() => {
            setTempDropItem(false);
            setShowTemplateModal(false);
          }}
          onUse={() => {
            {
              tempDropItem && onDrop(tempDropItem);
              setTempDropItem(false);
              setShowTemplateModal(false);
            }
          }}
          onInstantiate={() => {
            tempDropItem && onDrop(tempDropItem, true);
            setTempDropItem(false);
            setShowTemplateModal(false);
          }}
        />
      )}
    </StyledSuggesterWrap>
  );
};
