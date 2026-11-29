import { useQueryClient } from "@tanstack/react-query";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";

import { UserEnums } from "@inkvisitor/shared/enums";
import { Explore } from "@inkvisitor/shared/types/query";
import api from "api";
import { Box, Button, Checkbox, IconButton, Panel, SwitchGroup } from "components";
import { LayoutSeparatorHorizontal, LayoutSeparatorVertical } from "components/advanced";
import { isAnyLayerOpen } from "components/basic/Modal/layerStack";
import { useUserQuery } from "hooks/react-query";
import { DetailPanelRevealProvider } from "hooks/useDetailPanelReveal";
import { useSearchParams } from "hooks/useSearchParamsContext";
import { MemoizedEntityDetailBox } from "pages/Main/containers/EntityDetailBox/EntityDetailBox";
import { MemoizedStatementEditorBox } from "pages/Main/containers/StatementEditorBox/StatementEditorBox";
import { BiBarChartAlt2, BiHide, BiRefresh, BiTable } from "react-icons/bi";
import { IcoHide, IcoSearch, IcoSquareFill } from "Theme/icons";
import { BsSquareFill, BsSquareHalf } from "react-icons/bs";
import { RiMenuFoldFill, RiMenuUnfoldFill } from "react-icons/ri";
import { toast } from "react-toastify";
import { useAppSelector } from "redux/hooks";
import { COLLAPSED_PANEL_WIDTH, hiddenBoxHeight, maxTabCount } from "Theme/constants";
import {
  animateBoxHeightVars,
  animatePanelWidthVars,
  setBoxHeightVars,
  setPanelWidthVars,
} from "utils/layoutTransition";
import { floorNumberToOneDecimal } from "utils/utils";
import {
  QUERY_BUILDER_MIN_HEIGHT,
  QUERY_DETAIL_PANEL_BOX_MIN_HEIGHT,
  QUERY_DETAIL_SEPARATOR_Y_PERCENT_POSITION,
  QUERY_LEFT_PANEL_MIN_WIDTH,
  QUERY_PAGE_SEPARATOR_X_PERCENT_POSITION,
  QUERY_RIGHT_PANEL_MIN_WIDTH,
  QUERY_SEARCH_PANEL_MIN_HEIGHT,
} from "./constants";
import { MemoizedExplorerBox } from "./Explorer/ExplorerBox";
import ExplorerTableIdsFilter from "./Explorer/ExplorerTable/Filters/ExplorerTableIdsFilter";
import ExplorerTableLabelFilter from "./Explorer/ExplorerTable/Filters/ExplorerTableLabelFilter";
import {
  defaultExploreStatsParams,
  ExploreActionType,
  exploreReducer,
  exploreStateInitial,
} from "./Explorer/state";
import {
  StyledCloseAllIcon,
  StyledCloseEditorIcon,
  StyledExpansionCount,
  StyledExpansionToggle,
  StyledRestoreBoxIcon,
  StyledQueryBuilderArea,
  StyledQueryScroller,
  StyledResultExpansionButtons,
  StyledSearchRow,
  StyledSearchRowCaption,
  StyledSearchRows,
  StyledSearchRowStack,
  StyledSearchRunCell,
} from "./ExplorerPageStyles";
import { FilterPopover } from "./FilterPopover/FilterPopover";
import { SearchFiltersPopover } from "./FloatingSearchContainer/SearchFiltersPopover";
import { MemoizedQueryBox } from "./Query/QueryBox";
import SavedQueriesPanel from "./SavedQueries/SavedQueriesPanel";
import { QueryAction, QueryActionType, queryReducer, queryStateInitial } from "./Query/state";
import { getAllEdges, getAllNodes, isQueryRequestEmpty } from "./Query/utils";
import { QueryValidity, QueryValidityProblem, queryWarnings } from "./types";
import {
  buildQueryWithResultExpansion,
  invalidateAllExplorerQueries,
  useQueryData,
} from "./useQueryData";
import { buildSearchSignature, buildStableSignature, getUuidsFilter, isEdgeValid } from "./utils";
import { ButtonSize, EditorBoxState } from "types";

interface ExplorerPage {}
export const ExplorerPage: React.FC<ExplorerPage> = ({}) => {
  const layoutWidth: number = useAppSelector((state) => state.layout.layoutWidth);
  const contentHeight: number = useAppSelector((state) => state.layout.contentHeight);

  const { data: userData } = useUserQuery(true);
  const isOwner = userData?.role === UserEnums.Role.Owner;
  const canBatchEdit = isOwner || userData?.role === UserEnums.Role.Admin;
  const canBatchReplace = canBatchEdit || userData?.role === UserEnums.Role.Editor;
  const {
    selectedDetailId,
    detailIdArray,
    clearAllDetailIds,
    appendDetailId,
    setSelectedDetailId,
    replaceDetailIds,
    statementId,
    setStatementId,
  } = useSearchParams();

  const [queryState, dispatchQueryState] = useReducer(queryReducer, queryStateInitial);
  // the builder's suggesters keep the class they show in their own state, so
  // every loaded query gets a builder mounted for it
  const [queryLoadCount, countQueryLoad] = useReducer((count: number) => count + 1, 0);
  const queryStateDispatch = useCallback((action: QueryAction) => {
    if (action.type === QueryActionType.setQueryState) {
      countQueryLoad();
    }
    dispatchQueryState(action);
  }, []);

  // Page-level result expansion (#2969): append the equivalents (SYN/IDE/AEE)
  // and/or subordinates (inverse SCL/SOE/HOL + child territories) of the final
  // result entities to the Explorer results. Sent to the server via the root
  // node's params (see buildQueryWithResultExpansion). Persisted across sessions.
  const includeSubordinatesStorageKey = "queryIncludeSubordinates";
  const includeEquivalentsStorageKey = "queryIncludeEquivalents";
  const [includeSubordinates, setIncludeSubordinates] = useState(
    () => localStorage.getItem(includeSubordinatesStorageKey) === "true",
  );
  const [includeEquivalents, setIncludeEquivalents] = useState(
    () => localStorage.getItem(includeEquivalentsStorageKey) === "true",
  );
  const handleToggleIncludeSubordinates = useCallback((value: boolean) => {
    localStorage.setItem(includeSubordinatesStorageKey, String(value));
    setIncludeSubordinates(value);
  }, []);
  const handleToggleIncludeEquivalents = useCallback((value: boolean) => {
    localStorage.setItem(includeEquivalentsStorageKey, String(value));
    setIncludeEquivalents(value);
  }, []);

  const [exploreState, exploreStateDispatch] = useReducer(exploreReducer, exploreStateInitial);

  // No search criteria yet -> the query is not fired (see useQueryData); the
  // explorer views use this to prompt the user instead of showing empty results.
  const isRequestEmpty = useMemo(
    () => isQueryRequestEmpty(queryState, exploreState),
    [queryState, exploreState],
  );

  /**
   * Collects all problems with the query state
   */

  const queryStateValidity = useMemo<QueryValidity>(() => {
    let isValid = true;
    let problems: QueryValidityProblem[] = [];

    const allEdges = getAllEdges(queryState);
    const allNodes = getAllNodes(queryState);

    allNodes.forEach((node) => {
      // if edge is invalid for the source node
      node.edges.forEach((edge) => {
        if (!isEdgeValid(node, edge)) {
          isValid = false;
          problems.push({
            source: edge.id,
            text: "Invalid edge",
          });
        }
      });
    });

    // // if edge has an invalid target node
    // allEdges.forEach((edge) => {
    //   if (!Query.isTargetNodeValid(edge.node.type, edge.type)) {
    //     isValid = false;
    //     problems.push({
    //       source: edge.node.id,
    //       text: "Invalid target node",
    //     });
    //   }
    // });

    return {
      problems: [...problems, ...queryWarnings(queryState)],
      isValid,
    };
  }, [queryState]);

  // Explorer view mode (Table / Stats) toggle, surfaced as Box header buttons.
  // Preserve the inactive view's config so toggling does not lose columns / stats.
  const lastColumnsRef = useRef<Explore.IExploreColumn[]>([]);
  const lastStatsRef = useRef<Explore.IExploreStatsParams>(defaultExploreStatsParams);
  useEffect(() => {
    if (exploreState.view.mode === Explore.EViewMode.Table) {
      lastColumnsRef.current = exploreState.view.columns;
    } else {
      lastStatsRef.current = exploreState.view.stats;
    }
  }, [exploreState.view]);

  const setExploreViewMode = (mode: Explore.EViewMode) => {
    if (mode === exploreState.view.mode) {
      return;
    }
    const nextView: Explore.IView =
      mode === Explore.EViewMode.Stats
        ? { mode: Explore.EViewMode.Stats, stats: lastStatsRef.current }
        : { mode: Explore.EViewMode.Table, columns: lastColumnsRef.current };
    exploreStateDispatch({ type: ExploreActionType.setViewMode, payload: nextView });
  };
  const isStatsView = exploreState.view.mode === Explore.EViewMode.Stats;

  // table columns as the Table view shows them, also while the Stats view is up
  const tableColumns =
    exploreState.view.mode === Explore.EViewMode.Table
      ? exploreState.view.columns
      : lastColumnsRef.current;

  const handleLoadTableColumns = (columns: Explore.IExploreColumn[]) => {
    if (exploreState.view.mode === Explore.EViewMode.Table) {
      exploreStateDispatch({ type: ExploreActionType.setColumns, payload: { columns } });
    } else {
      // the Table view picks these up when the user switches back to it
      lastColumnsRef.current = columns;
    }
  };

  const queryClient = useQueryClient();

  const handleInvalidateQuery = () => {
    invalidateAllExplorerQueries(queryClient);
  };

  const stableSignature = useMemo(() => {
    return buildStableSignature(queryState as any, exploreState as any, {
      includeEquivalents,
      includeSubordinates,
    });
  }, [queryState, exploreState, includeEquivalents, includeSubordinates]);

  const searchSignature = useMemo(() => {
    return buildSearchSignature(queryState as any, exploreState as any, {
      includeEquivalents,
      includeSubordinates,
    });
  }, [queryState, exploreState, includeEquivalents, includeSubordinates]);

  // Only fire the API query when the user explicitly submits via Run Search or
  // Enter. View-only changes (adding/removing columns, switching view mode) do
  // not require an explicit submit — they match the committed search signature
  // and re-fetch automatically because the cache key (stableSignature) changes.
  const [committedSearchSignature, setCommittedSearchSignature] = useState<string | null>(null);

  // Expansion flags of the search that produced the results on screen. The
  // toggles can be flipped without running a search, so the banner above the
  // results describes these rather than the live toggle state.
  const [committedExpansion, setCommittedExpansion] = useState({
    equivalents: false,
    subordinates: false,
  });

  const [uuidsClearSignal, setUuidsClearSignal] = useState(0);
  const uuidFilterCount = getUuidsFilter(exploreState.filters)?.ids.length ?? 0;

  const handleRunSearch = useCallback(() => {
    setCommittedSearchSignature(searchSignature);
    setCommittedExpansion({
      equivalents: includeEquivalents,
      subordinates: includeSubordinates,
    });
  }, [searchSignature, includeEquivalents, includeSubordinates]);

  // Global Enter shortcut: run search unless focus is in a text input, textarea,
  // or select — except when that input lives inside a container marked with
  // [data-run-on-enter] (the search rows and filter panels), where Enter
  // should also trigger the search alongside any local handler on the input.
  // A dropdown focuses its own hidden text input, so it would otherwise swallow
  // Enter everywhere outside those containers; only an OPEN menu keeps Enter for
  // itself, where the key picks the highlighted option. An open modal owns
  // Enter (Ctrl+Enter applies it), so the search never runs behind one.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      if (isAnyLayerOpen()) return;
      const focused = document.activeElement;
      const tag = (focused?.tagName ?? "").toLowerCase();
      // a dropdown's focus sits on its search input, or on the control itself
      // when typing is off; aria-expanded lives on the control in both cases
      const dropdown = focused?.closest("[data-dropdown]");
      if (dropdown) {
        if (dropdown.querySelector("[aria-expanded='true']")) return;
      } else if (tag === "input" || tag === "textarea" || tag === "select") {
        if (!focused?.closest("[data-run-on-enter]")) return;
      }
      handleRunSearch();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [handleRunSearch]);

  // True when the user has criteria set but hasn't run the search yet (or has
  // changed the query since the last run).
  const isSearchPending = !isRequestEmpty && committedSearchSignature !== searchSignature;

  const onePercentOfContentHeight = useMemo(() => contentHeight / 100, [contentHeight]);
  const onePercentOfLayoutWidth = useMemo(() => layoutWidth / 100, [layoutWidth]);

  const handleExport = (rowIndices: number[], selectedColumnIds?: string[]) => {
    const exportExplore =
      selectedColumnIds && exploreState.view.mode === Explore.EViewMode.Table
        ? {
            ...exploreState,
            view: {
              ...exploreState.view,
              columns: exploreState.view.columns.filter((c: Explore.IExploreColumn) =>
                selectedColumnIds.includes(c.id),
              ),
            },
          }
        : exploreState;
    // export must run the same (resolved) query as the displayed results -
    // rowIndices are positional against the server-side result order
    return api.queryExport(
      buildQueryWithResultExpansion(queryState, includeEquivalents, includeSubordinates),
      exportExplore,
      rowIndices,
    );
  };

  const handleExportJson = (entityIds: string[]) =>
    api.queryExportJson(
      entityIds,
      buildQueryWithResultExpansion(queryState, includeEquivalents, includeSubordinates),
    );

  const explorerBoxMaximizedStorageKey = "queryExplorerBoxMaximized";
  const explorerBoxMinimizedStorageKey = "queryExplorerBoxMinimized";

  const persistSeparatorYPercent = (yPosition: number) => {
    const separatorYPercentPosition = floorNumberToOneDecimal(
      yPosition / onePercentOfContentHeight,
    );
    localStorage.setItem("querySeparatorYPosition", separatorYPercentPosition.toString());
  };

  const [explorerBoxMaximized, setExplorerBoxMaximized] = useState(
    () => localStorage.getItem(explorerBoxMaximizedStorageKey) === "true",
  );
  const [explorerBoxMinimized, setExplorerBoxMinimized] = useState(
    () =>
      localStorage.getItem(explorerBoxMinimizedStorageKey) === "true" &&
      localStorage.getItem(explorerBoxMaximizedStorageKey) !== "true",
  );
  const savedExplorerSeparatorYRef = useRef<number | null>(null);

  const getDefaultSeparatorYPosition = () => contentHeight / 2;

  const explorerMinimizedSeparatorY = contentHeight - QUERY_SEARCH_PANEL_MIN_HEIGHT;

  const handleSeparatorYPositionChange = (yPosition: number) => {
    if (querySeparatorYPosition !== yPosition) {
      if (explorerBoxMaximized && yPosition > QUERY_SEARCH_PANEL_MIN_HEIGHT) {
        setExplorerBoxMaximized(false);
        localStorage.setItem(explorerBoxMaximizedStorageKey, "false");
        savedExplorerSeparatorYRef.current = null;
      } else if (
        !explorerBoxMaximized &&
        !explorerBoxMinimized &&
        yPosition === QUERY_SEARCH_PANEL_MIN_HEIGHT &&
        querySeparatorYPosition !== QUERY_SEARCH_PANEL_MIN_HEIGHT
      ) {
        savedExplorerSeparatorYRef.current = querySeparatorYPosition;
        setExplorerBoxMaximized(true);
        localStorage.setItem(explorerBoxMaximizedStorageKey, "true");
      }

      if (explorerBoxMinimized && yPosition < explorerMinimizedSeparatorY) {
        setExplorerBoxMinimized(false);
        localStorage.setItem(explorerBoxMinimizedStorageKey, "false");
        savedExplorerSeparatorYRef.current = null;
      } else if (
        !explorerBoxMaximized &&
        !explorerBoxMinimized &&
        yPosition === explorerMinimizedSeparatorY &&
        querySeparatorYPosition !== explorerMinimizedSeparatorY
      ) {
        savedExplorerSeparatorYRef.current = querySeparatorYPosition;
        setExplorerBoxMinimized(true);
        localStorage.setItem(explorerBoxMinimizedStorageKey, "true");
      }

      setQuerySeparatorYPosition(yPosition);
      persistSeparatorYPercent(yPosition);
    }
  };

  const localStorageSeparatorYPosition = localStorage.getItem("querySeparatorYPosition");
  const [querySeparatorYPosition, setQuerySeparatorYPosition] = useState<number>(() => {
    if (localStorage.getItem(explorerBoxMaximizedStorageKey) === "true") {
      return QUERY_SEARCH_PANEL_MIN_HEIGHT;
    }
    if (localStorage.getItem(explorerBoxMinimizedStorageKey) === "true") {
      return contentHeight - QUERY_SEARCH_PANEL_MIN_HEIGHT;
    }
    return localStorageSeparatorYPosition
      ? Number(localStorageSeparatorYPosition) * (contentHeight / 100)
      : contentHeight / 2;
  });

  const [currentContentHeight, setCurrentContentHeight] = useState(contentHeight);

  useEffect(() => {
    if (explorerBoxMaximized) {
      setQuerySeparatorYPosition(QUERY_SEARCH_PANEL_MIN_HEIGHT);
      setCurrentContentHeight(contentHeight);
      return;
    }

    if (explorerBoxMinimized) {
      setQuerySeparatorYPosition(contentHeight - QUERY_SEARCH_PANEL_MIN_HEIGHT);
      setCurrentContentHeight(contentHeight);
      return;
    }

    const onePercentOfLastContentHeight = currentContentHeight / 100;
    const separatorXPercentPosition = floorNumberToOneDecimal(
      querySeparatorYPosition / onePercentOfLastContentHeight,
    );
    const newY = Math.max(
      QUERY_BUILDER_MIN_HEIGHT,
      Math.min(
        separatorXPercentPosition * onePercentOfContentHeight,
        contentHeight - QUERY_SEARCH_PANEL_MIN_HEIGHT,
      ),
    );
    setQuerySeparatorYPosition(newY);
    localStorage.setItem(
      "querySeparatorYPosition",
      floorNumberToOneDecimal(newY / onePercentOfContentHeight).toString(),
    );
    setCurrentContentHeight(contentHeight);
  }, [contentHeight, explorerBoxMaximized, explorerBoxMinimized]);

  const isExplorerNormal = !explorerBoxMaximized && !explorerBoxMinimized;

  const restoreExplorerToHalf = () => {
    const restoredHeight =
      savedExplorerSeparatorYRef.current !== null &&
      savedExplorerSeparatorYRef.current !== QUERY_SEARCH_PANEL_MIN_HEIGHT &&
      savedExplorerSeparatorYRef.current !== explorerMinimizedSeparatorY
        ? savedExplorerSeparatorYRef.current
        : getDefaultSeparatorYPosition();
    setExplorerBoxMaximized(false);
    localStorage.setItem(explorerBoxMaximizedStorageKey, "false");
    setExplorerBoxMinimized(false);
    localStorage.setItem(explorerBoxMinimizedStorageKey, "false");
    savedExplorerSeparatorYRef.current = null;
    setQuerySeparatorYPosition(restoredHeight);
    persistSeparatorYPercent(restoredHeight);
  };

  const handleMaximizeExplorerBox = () => {
    if (isExplorerNormal) {
      savedExplorerSeparatorYRef.current = querySeparatorYPosition;
      setExplorerBoxMaximized(true);
      localStorage.setItem(explorerBoxMaximizedStorageKey, "true");
      setQuerySeparatorYPosition(QUERY_SEARCH_PANEL_MIN_HEIGHT);
      persistSeparatorYPercent(QUERY_SEARCH_PANEL_MIN_HEIGHT);
      return;
    }

    restoreExplorerToHalf();
  };

  const getMaximizeExplorerBtnTooltip = () => {
    if (explorerBoxMinimized) {
      return "open explorer box";
    }
    if (explorerBoxMaximized) {
      return "restore half height";
    }
    return "maximize explorer box";
  };

  const toggleExplorerBoxMinimized = () => {
    savedExplorerSeparatorYRef.current = querySeparatorYPosition;
    setExplorerBoxMinimized(true);
    localStorage.setItem(explorerBoxMinimizedStorageKey, "true");
    if (explorerBoxMaximized) {
      setExplorerBoxMaximized(false);
      localStorage.setItem(explorerBoxMaximizedStorageKey, "false");
    }
    setQuerySeparatorYPosition(explorerMinimizedSeparatorY);
    persistSeparatorYPercent(explorerMinimizedSeparatorY);
  };

  const handleSeparatorXPositionChange = (xPosition: number) => {
    if (querySeparatorXPosition !== xPosition) {
      setQuerySeparatorXPosition(xPosition);

      const separatorXPercentPosition = floorNumberToOneDecimal(
        xPosition / onePercentOfLayoutWidth,
      );
      localStorage.setItem("querySeparatorXPosition", separatorXPercentPosition.toString());
    }
  };

  const localStorageSeparatorXPosition = localStorage.getItem("querySeparatorXPosition");
  const [querySeparatorXPosition, setQuerySeparatorXPosition] = useState<number>(
    localStorageSeparatorXPosition
      ? Number(localStorageSeparatorXPosition) * onePercentOfLayoutWidth
      : QUERY_PAGE_SEPARATOR_X_PERCENT_POSITION * onePercentOfLayoutWidth,
  );

  const [currentLayoutWidth, setCurrentLayoutWidth] = useState(layoutWidth);

  useEffect(() => {
    const onePercentOfLastLayoutWidth = currentLayoutWidth / 100;
    const separatorXPercentPosition = floorNumberToOneDecimal(
      querySeparatorXPosition / onePercentOfLastLayoutWidth,
    );
    const newX = Math.max(
      QUERY_LEFT_PANEL_MIN_WIDTH,
      Math.min(
        separatorXPercentPosition * onePercentOfLayoutWidth,
        layoutWidth - QUERY_RIGHT_PANEL_MIN_WIDTH,
      ),
    );
    setQuerySeparatorXPosition(newX);
    localStorage.setItem(
      "querySeparatorXPosition",
      floorNumberToOneDecimal(newX / onePercentOfLayoutWidth).toString(),
    );
    setCurrentLayoutWidth(layoutWidth);
  }, [layoutWidth]);

  const {
    data: queryData,
    error: queryError,
    isFetching: queryIsFetching,
    getCachedEntity,
  } = useQueryData({
    queryState,
    exploreState,
    stableSignature,
    searchSignature,
    queryStateValidity,
    committedSearchSignature,
    globalIncludeEquivalents: includeEquivalents,
    globalIncludeSubordinates: includeSubordinates,
  });

  // Rows the expansion added to the result that is actually displayed. A toggle
  // change moves the query to a new cache key, so no count is shown between the
  // toggle and the rerun rather than a number from the previous search.
  const expansionCounts = queryData?.expansion;

  // the detail panel holds the Detail box and, while a statement is open, the
  // Editor box under it
  const hasDetailTabs = !!(selectedDetailId || detailIdArray.length > 0);
  const isDetailOpen = hasDetailTabs || !!statementId;
  const isDetailPanelSplit = hasDetailTabs && !!statementId;

  // Held as a percentage of the content height, so a window resize keeps the
  // proportion between the Detail and Editor boxes.
  const detailSeparatorYPercentStorageKey = "queryDetailSeparatorYPosition";
  const [detailSeparatorYPercent, setDetailSeparatorYPercent] = useState<number>(() => {
    const stored = Number(localStorage.getItem(detailSeparatorYPercentStorageKey));
    return stored > 0 ? stored : QUERY_DETAIL_SEPARATOR_Y_PERCENT_POSITION;
  });
  const detailSeparatorYPosition = Math.min(
    Math.max(
      detailSeparatorYPercent * onePercentOfContentHeight,
      QUERY_DETAIL_PANEL_BOX_MIN_HEIGHT,
    ),
    contentHeight - QUERY_DETAIL_PANEL_BOX_MIN_HEIGHT,
  );

  const handleDetailSeparatorYPositionChange = (yPosition: number) => {
    const percent = floorNumberToOneDecimal(yPosition / onePercentOfContentHeight);
    setDetailSeparatorYPercent(percent);
    localStorage.setItem(detailSeparatorYPercentStorageKey, percent.toString());
  };

  // Maximizing or minimizing squeezes one of the two boxes down to its header.
  // The editor alone in the panel has no box to share the height with.
  const [editorBoxState, setEditorBoxState] = useState(EditorBoxState.Normal);
  const editorBoxLayout = isDetailPanelSplit ? editorBoxState : EditorBoxState.Normal;

  const handleMaximizeEditorBox = () => {
    setEditorBoxState(
      editorBoxLayout === EditorBoxState.Normal ? EditorBoxState.FullHeight : EditorBoxState.Normal,
    );
  };

  const getEditorMaximizeBtnTooltip = () => {
    switch (editorBoxLayout) {
      case EditorBoxState.Minimized:
        return "open editor box";
      case EditorBoxState.FullHeight:
        return "shrink editor box";
      default:
        return "maximize editor box";
    }
  };

  const queryLeftPanelExpandedStorageKey = "queryLeftPanelExpanded";
  const [queryLeftPanelExpanded, setQueryLeftPanelExpanded] = useState(
    () => localStorage.getItem(queryLeftPanelExpandedStorageKey) !== "false",
  );
  const savedLeftPanelSeparatorXRef = useRef<number | null>(null);

  const queryDetailPanelExpandedStorageKey = "queryDetailPanelExpanded";
  const [queryDetailPanelExpanded, setQueryDetailPanelExpanded] = useState(
    () => localStorage.getItem(queryDetailPanelExpandedStorageKey) !== "false",
  );
  const savedSeparatorXRef = useRef<number | null>(null);

  const toggleQueryLeftPanel = () => {
    setQueryLeftPanelExpanded((prev) => {
      const next = !prev;
      localStorage.setItem(queryLeftPanelExpandedStorageKey, String(next));
      if (prev) {
        savedLeftPanelSeparatorXRef.current = querySeparatorXPosition;
        if (isDetailOpen && !queryDetailPanelExpanded) {
          setQueryDetailPanelExpanded(true);
          localStorage.setItem(queryDetailPanelExpandedStorageKey, "true");
        }
      }
      return next;
    });
  };

  const toggleQueryDetailPanel = () => {
    setQueryDetailPanelExpanded((prev) => {
      const next = !prev;
      localStorage.setItem(queryDetailPanelExpandedStorageKey, String(next));
      if (!next) {
        if (!queryLeftPanelExpanded) {
          setQueryLeftPanelExpanded(true);
          localStorage.setItem(queryLeftPanelExpandedStorageKey, "true");
        }
        savedSeparatorXRef.current = querySeparatorXPosition;
      }
      return next;
    });
  };

  const expandQueryDetailPanel = useCallback(() => {
    setQueryDetailPanelExpanded((prev) => {
      if (prev) {
        return prev;
      }
      localStorage.setItem(queryDetailPanelExpandedStorageKey, "true");
      return true;
    });
  }, []);

  // Called by the handlers that open a statement or an entity, through
  // DetailPanelRevealProvider for the ones outside this page.
  const revealEditorBox = useCallback(() => {
    expandQueryDetailPanel();
    setEditorBoxState((state) =>
      state === EditorBoxState.Minimized ? EditorBoxState.Normal : state,
    );
  }, [expandQueryDetailPanel]);

  const revealDetailBox = useCallback(() => {
    expandQueryDetailPanel();
    setEditorBoxState((state) =>
      state === EditorBoxState.FullHeight ? EditorBoxState.Normal : state,
    );
  }, [expandQueryDetailPanel]);

  // A box squeezed to its header opens back up from its header, and a collapsed
  // panel expands from either box's strip. Any other header click does nothing.
  const handleDetailPanelBoxHeaderClick = () => {
    if (queryDetailPanelExpanded) {
      setEditorBoxState(EditorBoxState.Normal);
    } else {
      toggleQueryDetailPanel();
    }
  };

  const detailPanelReveal = useMemo(
    () => ({ revealEditor: revealEditorBox, revealDetail: revealDetailBox }),
    [revealEditorBox, revealDetailBox],
  );

  // a minimized or maximized editor left behind would come back the next time
  // the Detail box opens
  useEffect(() => {
    if (!hasDetailTabs) {
      setEditorBoxState(EditorBoxState.Normal);
    }
  }, [hasDetailTabs]);

  const openEntityInDetail = useCallback(
    (entityId: string) => {
      revealDetailBox();

      if (detailIdArray.includes(entityId)) {
        setSelectedDetailId(entityId);
      } else {
        appendDetailId(entityId, maxTabCount);
      }
    },
    [appendDetailId, detailIdArray, revealDetailBox, setSelectedDetailId],
  );

  const openEntitiesInDetail = useCallback(
    (entityIds: string[]) => {
      if (entityIds.length === 0) {
        return;
      }

      revealDetailBox();

      let idsToAdd = entityIds;
      if (entityIds.length > maxTabCount) {
        toast.info(
          `Maximum number of tabs reached, only the first ${maxTabCount} displayed.`,
        );
        idsToAdd = entityIds.slice(0, maxTabCount);
      }

      // the tab strip fills from the left and hides the tail behind its caret,
      // so the entities opened here lead and the older ones give way first
      const filteredArray = detailIdArray.filter((id) => !idsToAdd.includes(id));
      let newDetailIdArray = idsToAdd.concat(filteredArray);
      if (newDetailIdArray.length > maxTabCount) {
        newDetailIdArray = newDetailIdArray.slice(0, maxTabCount);
      }

      replaceDetailIds(newDetailIdArray);
      setSelectedDetailId(idsToAdd[0]);
    },
    [detailIdArray, revealDetailBox, replaceDetailIds, setSelectedDetailId],
  );

  useEffect(() => {
    if (queryLeftPanelExpanded && savedLeftPanelSeparatorXRef.current !== null) {
      setQuerySeparatorXPosition(savedLeftPanelSeparatorXRef.current);
      savedLeftPanelSeparatorXRef.current = null;
    }
  }, [queryLeftPanelExpanded]);

  useEffect(() => {
    if (queryDetailPanelExpanded && savedSeparatorXRef.current !== null) {
      setQuerySeparatorXPosition(savedSeparatorXRef.current);
      savedSeparatorXRef.current = null;
    }
  }, [queryDetailPanelExpanded]);

  const detailPanelWidth = useMemo(() => {
    if (!isDetailOpen) {
      return 0;
    }
    if (!queryDetailPanelExpanded) {
      return COLLAPSED_PANEL_WIDTH;
    }
    return layoutWidth - (queryLeftPanelExpanded ? querySeparatorXPosition : COLLAPSED_PANEL_WIDTH);
  }, [
    isDetailOpen,
    queryDetailPanelExpanded,
    queryLeftPanelExpanded,
    layoutWidth,
    querySeparatorXPosition,
  ]);

  const leftPanelWidth = useMemo(() => {
    if (!queryLeftPanelExpanded) {
      return COLLAPSED_PANEL_WIDTH;
    }
    return isDetailOpen ? layoutWidth - detailPanelWidth : layoutWidth;
  }, [queryLeftPanelExpanded, isDetailOpen, layoutWidth, detailPanelWidth]);

  // Opening the Detail panel takes width from the Query box, and its search
  // rows hold the label filter, the filter buttons, both expansion toggles and
  // run search. A narrow box drops the row captions, the one part the rows
  // read fine without.
  //
  // Held as a boolean rather than derived from leftPanelWidth so a separator drag
  // can feed it the width it is writing to the CSS vars, ahead of the drop
  // that lands that width in state. Fed per pointer event, so the ref keeps
  // React out of every move that stays on one side of the breakpoint.
  const [compactHeader, setCompactHeader] = useState(false);
  const compactHeaderRef = useRef(false);

  // the search rows float over the bottom of the query tree, which reserves their height
  // below its last node
  const [searchRowsElement, setSearchRowsElement] = useState<HTMLDivElement | null>(null);
  const [searchRowsHeight, setSearchRowsHeight] = useState(0);
  useLayoutEffect(() => {
    if (!searchRowsElement) {
      return;
    }
    const observer = new ResizeObserver(() =>
      setSearchRowsHeight(searchRowsElement.offsetHeight),
    );
    observer.observe(searchRowsElement);
    return () => observer.disconnect();
  }, [searchRowsElement]);

  // the search rows sit above the query tree's horizontal scrollbar and centre beside its
  // vertical one; a scrollbar hidden or drawn over the content takes no room
  const [queryScrollerElement, setQueryScrollerElement] = useState<HTMLDivElement | null>(null);
  const [queryScrollbars, setQueryScrollbars] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!queryScrollerElement) {
      return;
    }
    // a scrollbar taking or giving back its room resizes the content box observed here
    const observer = new ResizeObserver(() => {
      const { offsetWidth, clientWidth, offsetHeight, clientHeight } = queryScrollerElement;
      const width = offsetWidth - clientWidth;
      const height = offsetHeight - clientHeight;
      setQueryScrollbars((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    });
    observer.observe(queryScrollerElement);
    return () => observer.disconnect();
  }, [queryScrollerElement]);

  const applyHeaderBreakpoints = useCallback((width: number) => {
    const compact = width < 540;
    if (compact === compactHeaderRef.current) {
      return;
    }
    compactHeaderRef.current = compact;
    setCompactHeader(compact);
  }, []);

  useEffect(() => {
    applyHeaderBreakpoints(leftPanelWidth);
  }, [leftPanelWidth, applyHeaderBreakpoints]);

  // The panels render from these variables. A separator drag overwrites them
  // directly for the duration of the drag and lands here on drop.
  useLayoutEffect(() => {
    animatePanelWidthVars([leftPanelWidth, detailPanelWidth], "explorerPage");
  }, [leftPanelWidth, detailPanelWidth]);

  const getEditorBoxHeight = (detailSeparatorY: number) => {
    if (!isDetailPanelSplit) {
      return contentHeight;
    }
    switch (editorBoxLayout) {
      case EditorBoxState.FullHeight:
        return contentHeight - hiddenBoxHeight;
      case EditorBoxState.Minimized:
        return hiddenBoxHeight;
      default:
        return contentHeight - detailSeparatorY;
    }
  };

  // A drag preview of either horizontal separator writes every box height, so
  // the boxes of the other panel keep theirs through the drag.
  const getBoxHeights = (queryBuilderHeight: number, detailSeparatorY: number) => {
    const editorHeight = getEditorBoxHeight(detailSeparatorY);
    return {
      queryBuilder: queryBuilderHeight,
      explorer: contentHeight - queryBuilderHeight,
      queryDetail: isDetailPanelSplit ? contentHeight - editorHeight : contentHeight,
      queryEditor: editorHeight,
    };
  };
  const boxHeights = getBoxHeights(querySeparatorYPosition, detailSeparatorYPosition);

  // Same for the boxes the horizontal separators split.
  useLayoutEffect(() => {
    animateBoxHeightVars(boxHeights, "explorerPage");
  }, [
    boxHeights.queryBuilder,
    boxHeights.explorer,
    boxHeights.queryDetail,
    boxHeights.queryEditor,
  ]);

  const detailPanelToggleButton = (
    <IconButton
      key="toggle-query-detail-panel"
      tooltipLabel={queryDetailPanelExpanded ? "collapse detail box" : "expand detail box"}
      icon={queryDetailPanelExpanded ? <RiMenuUnfoldFill /> : <RiMenuFoldFill />}
      onClick={toggleQueryDetailPanel}
    />
  );

  return (
    <DetailPanelRevealProvider value={detailPanelReveal}>
      {queryLeftPanelExpanded && isExplorerNormal && querySeparatorYPosition > 0 && (
        <LayoutSeparatorHorizontal
          panelIndex={0}
          boxHeightVarKey="queryBuilder"
          applyPreview={(yPosition) =>
            setBoxHeightVars(getBoxHeights(yPosition, detailSeparatorYPosition), "explorerPage")
          }
          topPositionMin={QUERY_BUILDER_MIN_HEIGHT}
          topPositionMax={contentHeight - QUERY_SEARCH_PANEL_MIN_HEIGHT}
          separatorYPosition={querySeparatorYPosition}
          setSeparatorYPosition={(yPosition) => handleSeparatorYPositionChange(yPosition)}
        />
      )}

      {isDetailPanelSplit &&
        queryDetailPanelExpanded &&
        editorBoxLayout === EditorBoxState.Normal && (
          <LayoutSeparatorHorizontal
            panelIndex={1}
            boxHeightVarKey="queryDetail"
            applyPreview={(yPosition) =>
              setBoxHeightVars(getBoxHeights(querySeparatorYPosition, yPosition), "explorerPage")
            }
            topPositionMin={QUERY_DETAIL_PANEL_BOX_MIN_HEIGHT}
            topPositionMax={contentHeight - QUERY_DETAIL_PANEL_BOX_MIN_HEIGHT}
            separatorYPosition={detailSeparatorYPosition}
            setSeparatorYPosition={handleDetailSeparatorYPositionChange}
          />
        )}

      {isDetailOpen &&
        queryLeftPanelExpanded &&
        queryDetailPanelExpanded &&
        querySeparatorXPosition > 0 && (
          <LayoutSeparatorVertical
            separatorXPosition={querySeparatorXPosition}
            // the separator only renders with both panels expanded, where the
            // left panel reaches exactly to it
            resolveDrag={(xPosition) => {
              const resolved = Math.min(
                Math.max(xPosition, QUERY_LEFT_PANEL_MIN_WIDTH),
                layoutWidth - QUERY_RIGHT_PANEL_MIN_WIDTH,
              );
              setPanelWidthVars([resolved, layoutWidth - resolved], "explorerPage");
              applyHeaderBreakpoints(resolved);
              return resolved;
            }}
            setSeparatorXPosition={(xPosition) => handleSeparatorXPositionChange(xPosition)}
          />
        )}

      <Panel width={leftPanelWidth} widthVarIndex={0}>
        {queryLeftPanelExpanded ? (
          <>
            <Box
              noFrame
              borderColor="white"
              height={querySeparatorYPosition}
              heightVarKey="queryBuilder"
              label="Query Builder"
              disableScroll
              floatingHeader
              floatingHeaderInsetRight={queryScrollbars.width}
              disableHeaderClick={!explorerBoxMaximized}
              onHeaderClick={handleMaximizeExplorerBox}
              buttons={[
                <>
                  {!explorerBoxMaximized && (
                    <SavedQueriesPanel
                      queryState={queryState}
                      queryStateDispatch={queryStateDispatch}
                      includeEquivalents={includeEquivalents}
                      includeSubordinates={includeSubordinates}
                      onToggleIncludeEquivalents={handleToggleIncludeEquivalents}
                      onToggleIncludeSubordinates={handleToggleIncludeSubordinates}
                      exploreFilters={exploreState.filters}
                      exploreDispatch={exploreStateDispatch}
                      tableColumns={tableColumns}
                      onLoadTableColumns={handleLoadTableColumns}
                    />
                  )}
                </>,
                <>
                  {/* collapsing the left panel only makes sense while the detail
                      panel is there to take over the freed width */}
                  {isDetailOpen && (
                    <IconButton
                      key="toggle-query-left-panel"
                      tooltipLabel="collapse left panel"
                      icon={<RiMenuFoldFill />}
                      onClick={toggleQueryLeftPanel}
                    />
                  )}
                </>,
              ]}
            >
              <StyledQueryBuilderArea>
                <StyledQueryScroller
                  ref={setQueryScrollerElement}
                  $searchRowsHeight={searchRowsHeight}
                >
                  <MemoizedQueryBox
                    key={queryLoadCount}
                    state={queryState}
                    dispatch={queryStateDispatch}
                    isQueryFetching={queryIsFetching}
                    queryError={queryError}
                    queryStateValidity={queryStateValidity}
                    onOpenEntityInDetail={openEntityInDetail}
                  />
                </StyledQueryScroller>
                {/* top to bottom in the order the server applies them: the
                    filters narrow the query matches, then the expansion adds to
                    what is left */}
                <StyledSearchRows
                  ref={setSearchRowsElement}
                  $scrollbarWidth={queryScrollbars.width}
                  $scrollbarHeight={queryScrollbars.height}
                  $hidden={explorerBoxMaximized}
                >
                  <StyledSearchRowStack>
                    <StyledSearchRow data-run-on-enter="true">
                      {!compactHeader && (
                        <StyledSearchRowCaption>Narrow results</StyledSearchRowCaption>
                      )}
                      <ExplorerTableLabelFilter
                        filters={exploreState.filters}
                        dispatch={exploreStateDispatch}
                      />
                      {/* beside the button, the popovers take the window's height, which
                          neither the builder above nor the Explorer below has */}
                      <SearchFiltersPopover
                        filters={exploreState.filters}
                        dispatch={exploreStateDispatch}
                        placement="right"
                      />
                      <FilterPopover
                        label="UUIDs"
                        title="Entity UUIDs"
                        count={uuidFilterCount}
                        tooltipLabel="keep only the entities with these UUIDs"
                        placement="right"
                        onClear={() => {
                          exploreStateDispatch({
                            type: ExploreActionType.setUuidsFilter,
                            payload: { ids: [] },
                          });
                          setUuidsClearSignal((signal) => signal + 1);
                        }}
                      >
                        <ExplorerTableIdsFilter
                          filters={exploreState.filters}
                          dispatch={exploreStateDispatch}
                          clearSignal={uuidsClearSignal}
                        />
                      </FilterPopover>
                    </StyledSearchRow>
                    <StyledSearchRow data-run-on-enter="true">
                      {!compactHeader && (
                        <StyledSearchRowCaption>Expand results</StyledSearchRowCaption>
                      )}
                      <StyledResultExpansionButtons>
                        {/* accent colours echo the eq/sub badges on the resulting
                            entity tags (see StyledExpansionBadge). The pill takes the
                            click as well as the box, and Checkbox stops its own click
                            from bubbling, so a hit on the box toggles exactly once. */}
                        <StyledExpansionToggle
                          $active={includeEquivalents}
                          $variant="equivalent"
                          onClick={() => handleToggleIncludeEquivalents(!includeEquivalents)}
                        >
                          <Checkbox
                            label="Equivalents"
                            size={14}
                            color="info"
                            value={includeEquivalents}
                            tooltipLabel="include equivalents"
                            tooltipContent="Also include entities equivalent (SYN, IDE, AEE) to the query results."
                            onChangeFn={handleToggleIncludeEquivalents}
                            disableEnterKey
                          />
                          {includeEquivalents && expansionCounts !== undefined && (
                            <StyledExpansionCount $variant="equivalent">
                              +{expansionCounts.equivalents}
                            </StyledExpansionCount>
                          )}
                        </StyledExpansionToggle>
                        <StyledExpansionToggle
                          $active={includeSubordinates}
                          $variant="subordinate"
                          onClick={() => handleToggleIncludeSubordinates(!includeSubordinates)}
                        >
                          <Checkbox
                            label="Subordinates"
                            size={14}
                            color="warning"
                            value={includeSubordinates}
                            tooltipLabel="include subordinates"
                            tooltipContent="Also include subordinate entities (subclasses, subordinates, meronyms and child territories, all levels) of the query results."
                            onChangeFn={handleToggleIncludeSubordinates}
                            disableEnterKey
                          />
                          {includeSubordinates && expansionCounts !== undefined && (
                            <StyledExpansionCount $variant="subordinate">
                              +{expansionCounts.subordinates}
                            </StyledExpansionCount>
                          )}
                        </StyledExpansionToggle>
                      </StyledResultExpansionButtons>
                    </StyledSearchRow>
                  </StyledSearchRowStack>
                  {/* sits beside both rows, as it runs the search with the settings of both */}
                  <StyledSearchRunCell>
                    <Button
                      tooltipLabel="run search (Enter)"
                      label="search"
                      icon={<IcoSearch size={14} />}
                      color="query2"
                      textColor="query2Text"
                      disabled={!isSearchPending}
                      onClick={handleRunSearch}
                      fullHeight
                    />
                  </StyledSearchRunCell>
                </StyledSearchRows>
              </StyledQueryBuilderArea>
            </Box>
            <Box
              noFrame
              borderColor="white"
              height={contentHeight - querySeparatorYPosition}
              heightVarKey="explorer"
              label="Explorer"
              disableHeaderClick
              onHeaderClick={handleMaximizeExplorerBox}
              headerComponent={
                <SwitchGroup key="explorer-view-mode" activeIndex={isStatsView ? 1 : 0}>
                  <Button
                    size={ButtonSize.Medium}
                    tooltipLabel="table view"
                    label="table"
                    shape="rounded-sm"
                    noBorder
                    inverted
                    noBackground
                    textColor={isStatsView ? undefined : "white"}
                    noHoverBackground={!isStatsView}
                    color={isStatsView ? "greyer" : "primary"}
                    icon={<BiTable />}
                    onClick={() => {
                      setExploreViewMode(Explore.EViewMode.Table);
                      if (explorerBoxMinimized) restoreExplorerToHalf();
                    }}
                    textRegular={isStatsView}
                  />
                  <Button
                    size={ButtonSize.Medium}
                    tooltipLabel="stats view"
                    label="stats"
                    shape="rounded-sm"
                    noBorder
                    inverted
                    noBackground
                    textColor={isStatsView ? "white" : undefined}
                    noHoverBackground={isStatsView}
                    color={!isStatsView ? "greyer" : "primary"}
                    icon={<BiBarChartAlt2 />}
                    onClick={() => {
                      setExploreViewMode(Explore.EViewMode.Stats);
                      if (explorerBoxMinimized) restoreExplorerToHalf();
                    }}
                    textRegular={!isStatsView}
                  />
                </SwitchGroup>
              }
              buttons={[
                <IconButton
                  key="refresh queries"
                  tooltipLabel="refresh data"
                  icon={<BiRefresh />}
                  onClick={handleInvalidateQuery}
                />,
                <IconButton
                  key="maximize-explorer-box"
                  dataTestId="maximize-explorer-box"
                  tooltipLabel={getMaximizeExplorerBtnTooltip()}
                  icon={
                    isExplorerNormal ? (
                      <BsSquareFill />
                    ) : (
                      <BsSquareHalf style={{ transform: "rotate(270deg)" }} />
                    )
                  }
                  onClick={handleMaximizeExplorerBox}
                />,
                <>
                  {!explorerBoxMinimized && (
                    <IconButton
                      key="minimize-explorer-box"
                      dataTestId="minimize-explorer-box"
                      tooltipLabel="minimize explorer box"
                      icon={<BiHide />}
                      onClick={toggleExplorerBoxMinimized}
                    />
                  )}
                </>,
                <>
                  {isDetailOpen && (
                    <IconButton
                      key="toggle-query-left-panel"
                      tooltipLabel="collapse left panel"
                      icon={<RiMenuFoldFill />}
                      onClick={toggleQueryLeftPanel}
                    />
                  )}
                </>,
              ]}
            >
              <MemoizedExplorerBox
                state={exploreState}
                dispatch={exploreStateDispatch}
                data={queryData}
                isQueryFetching={queryIsFetching}
                isRequestEmpty={isRequestEmpty}
                isSearchPending={isSearchPending}
                queryError={queryError}
                onExport={handleExport}
                stableSignature={stableSignature}
                getCachedEntity={getCachedEntity}
                onOpenEntityInDetail={openEntityInDetail}
                onOpenEntitiesInDetail={openEntitiesInDetail}
                onExportJson={handleExportJson}
                includeEquivalents={committedExpansion.equivalents}
                includeSubordinates={committedExpansion.subordinates}
                onToggleIncludeEquivalents={handleToggleIncludeEquivalents}
                onToggleIncludeSubordinates={handleToggleIncludeSubordinates}
                canBatchEdit={canBatchEdit}
                canBatchReplace={canBatchReplace}
                isOwner={isOwner}
              />
            </Box>
          </>
        ) : (
          <Box
            noFrame
            borderColor="white"
            height={contentHeight}
            label="Query"
            isExpanded={false}
            onHeaderClick={toggleQueryLeftPanel}
            buttons={[
              <IconButton
                key="toggle-query-left-panel"
                tooltipLabel="expand query panel"
                icon={<RiMenuUnfoldFill />}
                onClick={toggleQueryLeftPanel}
              />,
            ]}
          />
        )}
      </Panel>
      {isDetailOpen && (
        <Panel width={detailPanelWidth} widthVarIndex={1}>
          {hasDetailTabs && (
            <Box
              label="Detail"
              borderColor="white"
              height={boxHeights.queryDetail}
              heightVarKey="queryDetail"
              disableScroll
              isExpanded={queryDetailPanelExpanded}
              onHeaderClick={handleDetailPanelBoxHeaderClick}
              disableHeaderClick={
                !queryDetailPanelExpanded || editorBoxLayout !== EditorBoxState.FullHeight
              }
              buttons={[
                <>
                  {queryDetailPanelExpanded && (
                    <IconButton
                      tooltipLabel="close all tabs"
                      icon={<StyledCloseAllIcon />}
                      onClick={clearAllDetailIds}
                    />
                  )}
                </>,
                detailPanelToggleButton,
              ]}
            >
              <MemoizedEntityDetailBox
                maxTabs={maxTabCount}
                onTabOpen={() => {
                  if (!queryDetailPanelExpanded) {
                    toggleQueryDetailPanel();
                  }
                }}
              />
            </Box>
          )}
          {statementId && (
            <Box
              label="Editor"
              borderColor="white"
              height={boxHeights.queryEditor}
              heightVarKey="queryEditor"
              isExpanded={queryDetailPanelExpanded}
              onHeaderClick={handleDetailPanelBoxHeaderClick}
              disableHeaderClick={
                !queryDetailPanelExpanded || editorBoxLayout !== EditorBoxState.Minimized
              }
              buttons={[
                <>
                  {queryDetailPanelExpanded && isDetailPanelSplit && (
                    <IconButton
                      tooltipLabel={getEditorMaximizeBtnTooltip()}
                      icon={
                        editorBoxLayout === EditorBoxState.Normal ? (
                          <IcoSquareFill />
                        ) : (
                          <StyledRestoreBoxIcon />
                        )
                      }
                      onClick={handleMaximizeEditorBox}
                    />
                  )}
                </>,
                <>
                  {queryDetailPanelExpanded &&
                    isDetailPanelSplit &&
                    editorBoxLayout !== EditorBoxState.Minimized && (
                      <IconButton
                        tooltipLabel="minimize editor box"
                        icon={<IcoHide />}
                        onClick={() => setEditorBoxState(EditorBoxState.Minimized)}
                      />
                    )}
                </>,
                <>
                  {queryDetailPanelExpanded && (
                    <IconButton
                      tooltipLabel="close editor box"
                      icon={<StyledCloseEditorIcon />}
                      onClick={() => {
                        setStatementId("");
                        setEditorBoxState(EditorBoxState.Normal);
                      }}
                    />
                  )}
                </>,
                detailPanelToggleButton,
              ]}
            >
              <MemoizedStatementEditorBox
                isExpanded={queryDetailPanelExpanded}
                isVisible={queryDetailPanelExpanded && editorBoxLayout !== EditorBoxState.Minimized}
              />
            </Box>
          )}
        </Panel>
      )}
    </DetailPanelRevealProvider>
  );
};
