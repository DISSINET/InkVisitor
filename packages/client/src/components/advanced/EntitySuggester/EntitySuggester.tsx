import { getStoredUserRole } from "utils/userStorage";
import {
  classesAll,
  dropdownWildCard,
  entitiesDictKeys,
} from "@inkvisitor/shared/dictionaries/entity";
import { NEARBY_SUGGESTIONS_LIMIT } from "@inkvisitor/shared/constants";
import { EntityEnums, UserEnums } from "@inkvisitor/shared/enums";
import {
  IEntity,
  IResponseBookmarkFolder,
  IResponseEntity,
  IStatement,
  ITerritory,
} from "@inkvisitor/shared/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { STATEMENT_LABEL_NOT_RECOMMENDED, wildCardChar } from "Theme/constants";
import { draftsNamed } from "./draftsNamed";
import api from "api";
import { Suggester, Button, IconWithTooltip } from "components";
import { CEntity, InstTemplate } from "constructors";
import { useDebounce, useDetailPanelReveal, useEntityEditing, useSearchParams } from "hooks";
import { useValueDropCopy } from "hooks/useValueDropCopy";
import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useDrop } from "react-dnd";
import { LuScanSearch } from "react-icons/lu";
import { IcoAnchor, IcoHome } from "Theme/icons";
import {
  ButtonSize,
  EntityColors,
  EntityDragItem,
  EntitySingleDropdownItem,
  SuggesterItemToCreate,
  ItemTypes,
} from "types";
import { deepCopy } from "utils/utils";
import { canCreateEntities, copiesDroppedValue } from "utils/valueDropCopy";
import { AddTerritoryModal, EntityCreateModal } from "..";
import { useBookmarksQuery, useUserQuery } from "hooks/react-query";
import { AnchoredNearbyContext, anchoredMatchingTyped } from "./anchoredNearby";

interface EntitySuggesterProps {
  categoryTypes?: EntityEnums.Class[];
  onSelected?: (id: string) => void;
  onPicked?: (entity: IEntity) => void;
  onChangeCategory?: (selectedOption: EntityEnums.Class | EntityEnums.Extension.Any) => void;
  onTyped?: (newType: string) => void;
  placeholder?: string;
  inputWidth?: number | "full";
  maxWidth?: number;
  // Explicit width for the suggestions dropdown, independent of the input width.
  // Set to intentionally show a wider results list.
  suggestionListWidth?: number;
  openDetailOnCreate?: boolean;
  // territoryId keys the cached set of entity ids already used in the territory,
  // used to render the home icon next to suggestion list items. The cache is
  // seeded by the StatementEditor from its territoryData - this component never
  // fetches it, so the icon only appears where that seed exists (StatementEditor).
  territoryId?: string;
  excludedEntityClasses?: EntityEnums.Class[];
  excludedActantIds?: string[];
  /**
   * Keeps the id of a dropped V instead of linking a copy of it. Set on targets
   * that point at an entity that already exists - a bookmark, a search filter,
   * a rule definition. A slot that stores a V links its own copy, see
   * copiesDroppedValue.
   */
  reuseDroppedValue?: boolean;
  filterEditorRights?: boolean;
  isInsideTemplate?: boolean;
  isInsideStatement?: boolean;
  // used for instantiating template T, entity suggestions
  territoryParentId?: string;
  // used for create entity modal
  parentTerritory?: IEntity;
  // not obligatory, only for specific creation like from annotator where calculation of order is needed
  onCreateStatement?: (entityCreateModalProps?: {
    label: string;
    detail: string;
    territoryId: string;
    language: EntityEnums.Language;
  }) => void;
  onEntityCreateMutationSuccess?: (entity: IEntity) => void;
  entityCreateStatementOrder?: number;

  // epistemic level of the anchor created for the new entity; forwarded to the
  // EntityCreateModal so the user can pick it there without closing the modal
  anchorElvl?: EntityEnums.Elvl;
  onAnchorElvlChange?: (elvl: EntityEnums.Elvl) => void;

  button?: React.ReactNode;
  // rendered inside the suggester input's trailing slot (only when disableCreate)
  rightContent?: React.ReactNode;
  // notifies the parent when the input gains/loses focus (e.g. the annotator
  // highlights the elvl group while the suggester is focused)
  onFocusChange?: (isFocused: boolean) => void;
  preSuggestions?: IEntity[];
  // listed in the given order above the search hits, whatever is typed, each
  // marked with the home icon. A suggester without them lists the entities of
  // AnchoredNearbyContext in their place, which the Editor provides.
  prioritySuggestions?: IEntity[];

  disableCreate?: boolean;
  disableTemplateInstantiation?: boolean;
  disableWildCard?: boolean;
  disableTemplatesAccept?: boolean;
  disableButtons?: boolean;

  disableEnter?: boolean;
  autoFocus?: boolean;
  autoFocusInput?: boolean;

  initTyped?: string;
  // seeds the class selection on mount and when the allowed classes change; the
  // suggester owns the live selection between those points
  initCategory?: EntityEnums.Class;
  // not necessary to base functionality, use wisely
  externalTyped?: string;

  alwaysShowCreateModal?: boolean;

  disabled?: boolean;
  isHidden?: boolean;
  // When the selected class is Statement, empties the input and shows a gray
  // hint placeholder ("label is not recommended for Statements"); restores the
  // previously typed text when switching back to another class. Statements are
  // not meant to carry a label.
  statementLabelHint?: boolean;
  disableCleanTypedAfterCreate?: boolean;
  clearableInput?: boolean;
  onEmptyAddButtonClick?: () => void;
}

// the best ranked matches only: a two-letter prefix matches thousands of
// entities, megabytes per keystroke. It leaves room for the rows the
// suggester filters out itself (rights, used actants, templates).
const SUGGESTIONS_SEARCH_LIMIT = 200;

/** every bookmarked entity once, in folder order */
const bookmarkedEntities = (folders: IResponseBookmarkFolder[]): IEntity[] => {
  const byId = new Map<string, IEntity>();
  for (const entity of folders.flatMap((folder) => folder.entities)) {
    if (!byId.has(entity.id)) {
      byId.set(entity.id, entity);
    }
  }
  return [...byId.values()];
};

/**
 * Internal heavy component. Use the wrapper export below to optionally defer mounting.
 */
const EntitySuggesterFull: React.FC<
  EntitySuggesterProps & {
    externalDroppedItem?: EntityDragItem | null;
    onConsumeExternalDrop?: () => void;
  }
> = ({
  categoryTypes = classesAll,
  onSelected = () => {},
  onPicked = () => {},
  onChangeCategory,
  onTyped,
  placeholder = "",
  inputWidth,
  maxWidth,
  suggestionListWidth,
  openDetailOnCreate = false,
  territoryId,
  excludedEntityClasses = [],
  filterEditorRights = false,
  excludedActantIds = [],
  reuseDroppedValue,
  isInsideTemplate = false,
  isInsideStatement = false,
  territoryParentId,
  parentTerritory,
  onCreateStatement,
  onEntityCreateMutationSuccess,
  entityCreateStatementOrder,
  anchorElvl,
  onAnchorElvlChange,

  button,
  rightContent,
  onFocusChange,
  preSuggestions,
  prioritySuggestions,

  disableCreate: disableCreateProp = false,
  disableTemplateInstantiation: disableTemplateInstantiationProp = false,
  disableWildCard = false,
  disableTemplatesAccept: disableTemplatesAcceptProp = false,
  disableButtons = false,
  disableEnter = false,
  autoFocus,
  autoFocusInput,

  initTyped,
  initCategory,
  externalTyped,

  alwaysShowCreateModal,

  disabled = false,
  isHidden = false,
  statementLabelHint = false,
  externalDroppedItem,
  onConsumeExternalDrop,
  disableCleanTypedAfterCreate = false,
  onEmptyAddButtonClick,
  clearableInput = true,
}) => {
  // where creating an entity would write too early (the JSON import's drafts),
  // no entity is created and no template is linked or instantiated
  const { createsEntities, createDraft, drafts } = useEntityEditing();
  const disableCreate = disableCreateProp || (!createsEntities && !createDraft);
  const disableTemplateInstantiation = disableTemplateInstantiationProp || !createsEntities;
  const disableTemplatesAccept = disableTemplatesAcceptProp || !createsEntities;

  const [typed, setTyped] = useState<string>(initTyped ?? "");
  // Remembers the input typed under a non-Statement class so it can be restored
  // when the user switches away from Statement (statementLabelHint mode).
  const preStatementTypedRef = useRef<string>(initTyped ?? "");
  const debouncedTyped = useDebounce(typed, 100);
  const [selectedCategory, setSelectedCategory] = useState<
    EntityEnums.Class | EntityEnums.Extension.Any
  >();
  // const [allCategories, setAllCategories] =
  //   useState<EntitySingleDropdownItem[]>();

  useEffect(() => {
    if (externalTyped !== undefined) {
      setTyped(externalTyped);
    }
  }, [externalTyped]);

  const allCategories = useMemo<EntitySingleDropdownItem[]>(() => {
    return categoryTypes.map((c) => {
      return {
        value: c,
        label: c,
        info: entitiesDictKeys[c]?.info,
      };
    });
  }, [categoryTypes]);

  // Seed the class selection on mount and whenever the allowed classes change
  // (an edge switch or a root-class change). initCategory is only the seed: the
  // suggester owns the selection afterwards, so a later initCategory leaves the
  // class the user picked in place.
  useEffect(() => {
    const seed =
      initCategory ??
      (!disableWildCard && categoryTypes.length > 1
        ? EntityEnums.Extension.Any
        : categoryTypes[0]);
    setSelectedCategory((prev) => (prev === seed ? prev : seed));
  }, [categoryTypes, disableWildCard]);

  const { appendDetailId } = useSearchParams();
  const { revealDetail } = useDetailPanelReveal();

  const openCreatedInDetail = (entityId: string) => {
    appendDetailId(entityId);
    revealDetail();
  };

  // get user data
  const userRole = getStoredUserRole();
  const { data: user } = useUserQuery();

  // the bookmarks load on the first right click into the input
  const [bookmarksOpened, setBookmarksOpened] = useState(false);
  const { data: bookmarkFolders } = useBookmarksQuery(bookmarksOpened);

  // Suggesions query
  const {
    status: statusStatement,
    data: suggestions,
    error: errorStatement,
    isFetching: isFetchingStatement,
  } = useQuery({
    queryKey: [
      "suggestion",
      debouncedTyped,
      selectedCategory,
      excludedEntityClasses,
    ],
    queryFn: async () => {
      const resSuggestions = await api.entitiesSearch({
        labelOrId: debouncedTyped + wildCardChar,
        class:
          selectedCategory === dropdownWildCard.value
            ? undefined
            : (selectedCategory as EntityEnums.Class),
        excluded: excludedEntityClasses.length ? excludedEntityClasses : undefined,
        limit: SUGGESTIONS_SEARCH_LIMIT,
      });

      return filterSuggestions(resSuggestions.data ?? []);
    },
    enabled:
      debouncedTyped.length > 1 &&
      !!selectedCategory &&
      !excludedEntityClasses.map((key) => key.valueOf()).includes(selectedCategory) &&
      api.isLoggedIn(),
  });

  // territory actants - the ids of entities already used in the territory, used
  // to mark such suggestions with a home icon. This never fetches: the StatementEditor
  // seeds this cache from its already-loaded territoryData (same id set as
  // api.entityIdsInTerritory). Elsewhere (e.g. entity detail) nothing seeds it,
  // so it resolves to [] and no home icon is shown - it is only relevant there.
  const { data: territoryActantIds } = useQuery<string[]>({
    queryKey: ["territoryActants", territoryId],
    queryFn: async () => [],
    enabled: !!territoryId,
    staleTime: Infinity,
  });

  const filterSuggestions = (suggestions: IResponseEntity[]) =>
    filterSuggestionsInOrder(
      deepCopy(suggestions).sort((a, b) => {
        if (a.status === EntityEnums.Status.Discouraged) {
          return 1;
        } else {
          return -1;
        }
      }),
    );

  const filterSuggestionsInOrder = (suggestions: IResponseEntity[]) => {
    return (
      suggestions
        .filter((s) =>
          filterEditorRights &&
          userRole !== UserEnums.Role.Admin &&
          userRole !== UserEnums.Role.Owner
            ? s.right === UserEnums.RoleMode.Write
            : s,
        )
        .filter((s) => (excludedActantIds.length ? !excludedActantIds.includes(s.id) : s))
        .filter((s) => (disableTemplatesAccept ? !s.isTemplate : s))
        // filter T or S template inside S template
        .filter(
          (s) =>
            !(
              (s.class === EntityEnums.Class.Territory ||
                s.class === EntityEnums.Class.Statement) &&
              s.isTemplate &&
              isInsideStatement &&
              isInsideTemplate
            ),
        )
        .filter((s) => categoryTypes.includes(s.class))
        .map((entity: IEntity) => {
          return {
            entity: entity,
            icons: territoryActantIds?.includes(entity.id)
              ? {
                  home: (
                    <IconWithTooltip
                      icon={<IcoHome size={12} />}
                      tooltipLabel="Used in this territory"
                    />
                  ),
                }
              : {},
          };
        })
    );
  };

  const handleClean = () => {
    setTyped("");
    onTyped && onTyped("");
  };

  useEffect(() => {
    if (initTyped && initTyped !== typed) {
      setTyped(initTyped);
    }
  }, [initTyped]);

  const queryClient = useQueryClient();

  const onMutationSuccess = (entity: IEntity) => {
    onSelected(entity.id);
    onPicked(entity);
    if (!disableCleanTypedAfterCreate) {
      handleClean();
    }
    // a draft opens where the drafts are, and nothing stored changed
    if (createDraft) {
      return;
    }
    if (openDetailOnCreate && entity.class !== EntityEnums.Class.Value) {
      openCreatedInDetail(entity.id);
    }
    if (entity.class === EntityEnums.Class.Territory) {
      queryClient.invalidateQueries({ queryKey: ["tree"] });
    }
    onEntityCreateMutationSuccess && onEntityCreateMutationSuccess(entity);
  };

  const entityCreateMutation = useMutation({
    mutationFn: async (newActant: IEntity | IStatement | ITerritory) =>
      await api.entityCreate(newActant),
    onSuccess: (data, variables) => {
      onMutationSuccess(variables);
    },
  });

  const handleCreate = (newCreated: {
    label: string;
    entityClass: EntityEnums.Class;
    detail?: string;
    language: EntityEnums.Language | false;
    territoryId?: string;
  }) => {
    if (user) {
      const newEntity = CEntity(
        {
          ...user.options,
          defaultLanguage: newCreated.language || user.options.defaultLanguage,
        },
        newCreated.entityClass,
        newCreated.label,
        newCreated.detail,
      );
      if (createDraft) {
        createDraft(newEntity);
        onMutationSuccess(newEntity);
      } else {
        entityCreateMutation.mutate(newEntity);
      }
    }
  };

  const [showAddTerritoryModal, setShowAddTerritoryModal] = useState(false);
  const [tempTemplateToInstantiate, setTempTemplateToInstantiate] = useState<ITerritory | false>(
    false,
  );

  const instantiateTerritory = async (
    territoryToInst: ITerritory,
    territoryParentId?: string,
  ): Promise<IEntity | false> => {
    return await InstTemplate(
      territoryToInst,
      getStoredUserRole() as UserEnums.Role,
      territoryParentId,
    );
  };

  const handleInstantiateTemplate = async (
    templateToDuplicate: IEntity | IStatement | ITerritory,
  ) => {
    let newEntity: IEntity | false;
    if (templateToDuplicate.class === EntityEnums.Class.Territory) {
      if (territoryParentId) {
        newEntity = await instantiateTerritory(
          templateToDuplicate as ITerritory,
          territoryParentId,
        );
      } else {
        setTempTemplateToInstantiate(templateToDuplicate as ITerritory);
        setShowAddTerritoryModal(true);
        return;
      }
    } else {
      newEntity = await InstTemplate(
        templateToDuplicate,
        getStoredUserRole() as UserEnums.Role,
      );
    }
    if (newEntity) {
      onSelected(newEntity.id);
      onPicked(newEntity);
      handleClean();
      if (openDetailOnCreate && templateToDuplicate.class !== EntityEnums.Class.Value) {
        openCreatedInDetail(newEntity.id);
      }
      if (templateToDuplicate.class === EntityEnums.Class.Territory) {
        queryClient.invalidateQueries({ queryKey: ["tree"] });
      }
    }
  };

  const handlePick = (newPicked: IEntity, instantiateTemplate?: boolean) => {
    if (instantiateTemplate && !disableTemplateInstantiation) {
      handleInstantiateTemplate(newPicked);
    } else {
      onSelected(newPicked.id);
      onPicked(newPicked);
      handleClean();
    }
  };

  const copyDroppedValue = useValueDropCopy();

  const copiesValue = (item: EntityDragItem) =>
    copiesDroppedValue({
      entityClass: item.entityClass,
      categoryTypes,
      reuseDroppedValue,
      // a copy of a dropped Value is written to the database at once
      canCreate: canCreateEntities(getStoredUserRole(), disableCreate || !createsEntities),
    });

  const handleDropped = async (newDropped: EntityDragItem, instantiateTemplate?: boolean) => {
    if (isWrongDropCategory) {
      return;
    }
    if (instantiateTemplate && !disableTemplateInstantiation) {
      newDropped.entity && handleInstantiateTemplate(newDropped.entity);
      return;
    }
    if (copiesValue(newDropped)) {
      const valueCopy = await copyDroppedValue(newDropped);
      if (valueCopy) {
        onSelected(valueCopy.id);
        onPicked(valueCopy);
        handleClean();
      }
      return;
    }
    onSelected(newDropped.id);
    newDropped.entity && onPicked(newDropped.entity);
    handleClean();
  };

  const [isWrongDropCategory, setIsWrongDropCategory] = useState(false);

  const handleHoverred = (newHoverred: EntityDragItem) => {
    const hoverredCategory = newHoverred.entityClass;
    if (
      !allCategories?.map((c) => c.value).includes(hoverredCategory) ||
      (disableTemplatesAccept && newHoverred.isTemplate) ||
      newHoverred.isDiscouraged ||
      excludedActantIds.includes(newHoverred.id) ||
      (excludedEntityClasses.includes(newHoverred.entityClass) && !copiesValue(newHoverred)) ||
      // the suggester picks a destination the user has to be able to write,
      // the same rule filterEditorRights applies to the typed suggestions
      (filterEditorRights && newHoverred.entityIsReadOnly) ||
      // Is T or S template inside S template
      ((newHoverred.entityClass === EntityEnums.Class.Territory ||
        newHoverred.entityClass === EntityEnums.Class.Statement) &&
        isInsideStatement &&
        isInsideTemplate &&
        newHoverred.isTemplate) ||
      disabled
    ) {
      setIsWrongDropCategory(true);
    } else {
      setIsWrongDropCategory(false);
    }
  };

  const [showCreateModal, setShowCreateModal] = useState(false);

  const getClassFilteredPreSuggestions = (suggestions: IEntity[]) => {
    let filteredSuggestions;
    if (selectedCategory !== dropdownWildCard.value) {
      filteredSuggestions = suggestions.filter((s) => s.class === selectedCategory);
    } else {
      filteredSuggestions = suggestions;
    }

    if (excludedEntityClasses.length) {
      filteredSuggestions = filteredSuggestions.filter(
        (entity) => !excludedEntityClasses.includes(entity.class),
      );
    }

    return filteredSuggestions;
  };

  const anchoredNearby = useContext(AnchoredNearbyContext);
  // the list is cut after the class filter, so a suggester narrowed to one
  // class still lists its closest entities
  const priorityRows = filterSuggestionsInOrder(
    getClassFilteredPreSuggestions(
      prioritySuggestions ?? anchoredMatchingTyped(anchoredNearby ?? [], typed),
    ),
  )
    .slice(0, NEARBY_SUGGESTIONS_LIMIT)
    .map((suggestion) => ({
      ...suggestion,
      icons: prioritySuggestions
        ? {
            home: (
              <IconWithTooltip
                icon={<IcoHome size={12} />}
                tooltipLabel="Used in the statements nearby"
              />
            ),
          }
        : // the home icon of an entity used in the territory stays beside it
          {
            ...suggestion.icons,
            anchor: (
              <IconWithTooltip
                icon={<IcoAnchor size={12} />}
                tooltipLabel="Anchored in the text nearby"
              />
            ),
          },
    }));

  // the drafts come first; an appended draft is listed as the drafts hold it,
  // not as stored
  const typedDrafts =
    drafts && debouncedTyped.length > 1
      ? draftsNamed(
          drafts,
          debouncedTyped,
          selectedCategory === dropdownWildCard.value ? undefined : selectedCategory,
          excludedEntityClasses,
        )
      : [];
  const typedSuggestions = typedDrafts.length
    ? [
        ...filterSuggestionsInOrder(
          typedDrafts.map((entity) => ({ ...entity, right: UserEnums.RoleMode.Write })),
        ),
        ...(suggestions ?? []).filter(
          ({ entity }) => !typedDrafts.some((typedDraft) => typedDraft.id === entity.id),
        ),
      ]
    : suggestions;

  const preRows =
    preSuggestions && filterSuggestions(getClassFilteredPreSuggestions(preSuggestions));
  // on an empty input the pre-suggestions follow the priority rows in one list,
  // which leaves out the entities listed twice
  const listsPreRows = !!preRows && priorityRows.length > 0 && typed.length === 0;

  return selectedCategory && allCategories && user ? (
    <>
      <Suggester
        isFetching={isFetchingStatement}
        suggestions={listsPreRows ? preRows : typedSuggestions || []}
        prioritySuggestions={priorityRows}
        preSuggestions={listsPreRows ? undefined : preRows}
        contextSuggestions={
          bookmarkFolders &&
          filterSuggestions(getClassFilteredPreSuggestions(bookmarkedEntities(bookmarkFolders)))
        }
        contextEmptyNote="no bookmarks to pick here"
        onContextOpen={() => setBookmarksOpened(true)}
        placeholder={
          statementLabelHint && selectedCategory === EntityEnums.Class.Statement
            ? STATEMENT_LABEL_NOT_RECOMMENDED
            : placeholder
        }
        typed={typed} // input value
        category={selectedCategory} // selected category
        categories={allCategories} // all possible categories
        onCancel={handleClean}
        onType={(newType: string) => {
          setTyped(newType);
          onTyped && onTyped(newType);
        }}
        onChangeCategory={(option) => {
          if (statementLabelHint) {
            const toStatement =
              option === EntityEnums.Class.Statement &&
              selectedCategory !== EntityEnums.Class.Statement;
            const fromStatement =
              option !== EntityEnums.Class.Statement &&
              selectedCategory === EntityEnums.Class.Statement;
            if (toStatement) {
              // remember the current text and clear so the hint placeholder shows
              preStatementTypedRef.current = typed;
              setTyped("");
              onTyped && onTyped("");
            } else if (fromStatement) {
              // restore the text typed before switching to Statement
              setTyped(preStatementTypedRef.current);
              onTyped && onTyped(preStatementTypedRef.current);
            }
          }
          setSelectedCategory(option);
          onChangeCategory && onChangeCategory(option);
        }}
        onCreate={(newCreated: SuggesterItemToCreate) => {
          handleCreate(newCreated);
        }}
        onPick={(newPicked: IEntity, instantiateTemplate?: boolean) => {
          handlePick(newPicked, instantiateTemplate);
        }}
        onDrop={(newDropped: EntityDragItem, instantiateTemplate?: boolean) => {
          if (!disabled) {
            handleDropped(newDropped, instantiateTemplate);
          }
        }}
        onHover={(newHoverred: EntityDragItem) => {
          handleHoverred(newHoverred);
        }}
        isWrongDropCategory={isWrongDropCategory}
        disableCreate={disableCreate}
        // the import leaves Statements out, so a draft can only point at a stored one
        createBlockedReason={
          createDraft && selectedCategory === EntityEnums.Class.Statement
            ? "Statements can't be created in the import; pick one from the search"
            : undefined
        }
        disableButtons={disableButtons}
        disableEnter={disableEnter}
        inputWidth={inputWidth}
        maxWidth={maxWidth}
        suggestionListWidth={suggestionListWidth}
        isInsideTemplate={isInsideTemplate}
        territoryParentId={territoryParentId}
        userOptions={user.options}
        autoFocus={autoFocus}
        autoFocusInput={autoFocusInput}
        disabled={disabled}
        showCreateModal={showCreateModal}
        setShowCreateModal={setShowCreateModal}
        alwaysShowCreateModal={alwaysShowCreateModal}
        disableWildCard={disableWildCard || allCategories.length < 2}
        button={button}
        rightContent={rightContent}
        disableTemplateInstantiation={disableTemplateInstantiation}
        onFocusChange={onFocusChange}
        isHidden={isHidden}
        externalDroppedItem={externalDroppedItem}
        onConsumeExternalDrop={onConsumeExternalDrop}
        onEmptyAddButtonClick={onEmptyAddButtonClick}
        clearableInput={clearableInput}
      />
      {showAddTerritoryModal && (
        <AddTerritoryModal
          onSubmit={async (territoryId: string) => {
            setShowAddTerritoryModal(false);
            const newEntity = await instantiateTerritory(
              tempTemplateToInstantiate as ITerritory,
              territoryId,
            );
            if (newEntity) {
              onSelected(newEntity.id);
              onPicked(newEntity);
              handleClean();
              if (openDetailOnCreate) {
                openCreatedInDetail(newEntity.id);
              }
              queryClient.invalidateQueries({ queryKey: ["tree"] });
            }
            setTempTemplateToInstantiate(false);
          }}
          onClose={() => setShowAddTerritoryModal(false)}
        />
      )}

      {showCreateModal && (
        <EntityCreateModal
          labelTyped={typed}
          categorySelected={
            selectedCategory !== EntityEnums.Extension.Any
              ? selectedCategory
              : allCategories[0].value
          }
          closeModal={() => setShowCreateModal(false)}
          onMutationSuccess={(entity) => onMutationSuccess(entity)}
          allowedEntityClasses={categoryTypes}
          parentTerritory={parentTerritory}
          entityCreateStatementOrder={entityCreateStatementOrder}
          onCreateStatement={onCreateStatement}
          anchorElvl={anchorElvl}
          onAnchorElvlChange={onAnchorElvlChange}
        />
      )}
    </>
  ) : (
    <div />
  );
};

/**
 * Wrapper that can defer mounting the heavy suggester until user interaction.
 * compactUntilHover: when true, show a small button; mount full suggester on hover/click.
 * Once mounted it stays mounted while it holds focus or typed text, so the
 * pointer can leave to reach the suggestion list without collapsing it.
 */
export const EntitySuggester: React.FC<EntitySuggesterProps & { compactUntilHover?: boolean }> = ({
  compactUntilHover = false,
  ...rest
}) => {
  const [isMinified, setIsMinified] = useState<boolean>(true);
  const hideTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pendingDropItem, setPendingDropItem] = useState<EntityDragItem | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [hasTypedText, setHasTypedText] = useState(false);
  // the delayed minify closes over the state of the render that scheduled it,
  // so it reads these refs for the values current when it fires
  const keepMountedRef = useRef(false);
  const isHoveredRef = useRef(false);

  useEffect(() => {
    keepMountedRef.current = isFocused || hasTypedText;
  }, [isFocused, hasTypedText]);

  const isDropValid = (item: EntityDragItem): boolean => {
    const {
      excludedActantIds = [],
      excludedEntityClasses = [],
      disableTemplatesAccept = false,
      isInsideTemplate = false,
      isInsideStatement = false,
      disabled = false,
      categoryTypes = classesAll,
      filterEditorRights = false,
      reuseDroppedValue,
      disableCreate = false,
    } = rest;

    if (disabled) return false;
    if (item.isDiscouraged) return false;
    if (filterEditorRights && item.entityIsReadOnly) return false;
    if (disableTemplatesAccept && item.isTemplate) return false;
    if (excludedActantIds.includes(item.id)) return false;
    const copiesValue = copiesDroppedValue({
      entityClass: item.entityClass,
      categoryTypes,
      reuseDroppedValue,
      canCreate: canCreateEntities(getStoredUserRole(), disableCreate),
    });
    if (excludedEntityClasses.includes(item.entityClass) && !copiesValue) return false;
    if (
      (item.entityClass === EntityEnums.Class.Territory ||
        item.entityClass === EntityEnums.Class.Statement) &&
      isInsideStatement &&
      isInsideTemplate &&
      item.isTemplate
    ) {
      return false;
    }
    // Allow only classes permitted by this suggester's categoryTypes
    if (!categoryTypes.includes(item.entityClass)) return false;
    return true;
  };

  const [, drop] = useDrop({
    accept: ItemTypes.TAG,
    canDrop: (item: EntityDragItem) => isDropValid(item),
    hover: (item, monitor) => {
      if (monitor.canDrop()) {
        setIsMinified(false);
      }
    },
    drop: (item: EntityDragItem, monitor) => {
      if (monitor.canDrop()) {
        setPendingDropItem(item);
        setIsMinified(false);
      }
    },
  });

  const clearHideTimeout = () => {
    if (hideTimeoutRef.current) {
      clearTimeout(hideTimeoutRef.current);
      hideTimeoutRef.current = null;
    }
  };

  /** Collapse back to the button unless the suggester is in use when the delay expires */
  const scheduleMinify = () => {
    clearHideTimeout();
    hideTimeoutRef.current = setTimeout(() => {
      hideTimeoutRef.current = null;
      if (!keepMountedRef.current && !isHoveredRef.current) {
        setIsMinified(true);
      }
    }, 1000);
  };

  const handleFocusChange = (focused: boolean) => {
    setIsFocused(focused);
    rest.onFocusChange?.(focused);
    if (!focused) {
      scheduleMinify();
    }
  };

  const handleTyped = (typed: string) => {
    setHasTypedText(typed.length > 0);
    rest.onTyped?.(typed);
  };

  useEffect(() => {
    if (containerRef.current) {
      drop(containerRef);
    }
    return () => clearHideTimeout();
  }, [drop]);

  if (!compactUntilHover) {
    return <EntitySuggesterFull {...rest} />;
  }

  // a suggester bound to a single class can say which one before it is opened;
  // one offering a choice has no class to stand for
  const soleCategory = rest.categoryTypes?.length === 1 ? rest.categoryTypes[0] : undefined;
  const minifiedColor =
    (soleCategory && EntityColors[soleCategory]?.color) || ("primary" as const);

  return (
    <div
      ref={containerRef}
      onMouseEnter={() => {
        isHoveredRef.current = true;
        clearHideTimeout();
        setIsMinified(false);
      }}
      onMouseLeave={() => {
        isHoveredRef.current = false;
        scheduleMinify();
      }}
      style={{ display: "inline-flex", alignItems: "center" }}
    >
      {isMinified ? (
        <Button
          tooltipLabel="Open suggester"
          icon={<LuScanSearch />}
          color={minifiedColor}
          shape="rounded-lg"
          size={ButtonSize.Medium}
          // inverted
        />
      ) : (
        <EntitySuggesterFull
          {...rest}
          // the field appears under the pointer, so it is already the thing the
          // user is aiming at - typing goes to the input, not to the class
          // dropdown that would otherwise take the focus on a multi-class field
          autoFocus
          autoFocusInput
          onFocusChange={handleFocusChange}
          onTyped={handleTyped}
          externalDroppedItem={pendingDropItem}
          onConsumeExternalDrop={() => setPendingDropItem(null)}
        />
      )}
    </div>
  );
};
