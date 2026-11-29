import React from "react";
import { useQueryClient } from "@tanstack/react-query";

import { IResponseQueryEntity } from "@inkvisitor/shared/types";
import { Explore } from "@inkvisitor/shared/types/query";
import { ExplorerTable } from "./ExplorerTable/ExplorerTable";
import { ExplorerStats } from "./ExplorerStats/ExplorerStats";
import ExplorerControlBar from "./ExplorerControlBar";
import { ExplorerTableBatchActionModal } from "./ExplorerTable/ExplorerTableBatchActionModal/ExplorerTableBatchActionModal";
import { ExploreAction } from "./state";
import { useExplorerControls } from "./useExplorerControls";
import { useInvalidateExplorerQuery } from "../useQueryData";
import { ResultExpansionBanner } from "./ResultExpansionBanner";
import {
  StyledExplorerColumn,
  StyledExplorerViewArea,
} from "./ExplorerBoxStyles";

interface ExplorerBoxProps {
  state: Explore.IExplore;
  dispatch: React.Dispatch<ExploreAction>;
  data: any | undefined;
  isQueryFetching: boolean;
  /** True when no search criteria are set, so no query is fired. */
  isRequestEmpty?: boolean;
  /** True when criteria are set but the search has not been run yet. */
  isSearchPending?: boolean;
  queryError: Error | null;
  onExport: (rowsSelected: number[], selectedColumnIds?: string[]) => Promise<void>;
  stableSignature?: string;
  getCachedEntity?: (rowIndex: number) => IResponseQueryEntity | undefined;
  onOpenEntityInDetail?: (entityId: string) => void;
  onOpenEntitiesInDetail?: (entityIds: string[]) => void;
  onExportJson?: (entityIds: string[]) => Promise<void>;

  /** Page-level result expansion (#2969), announced above the results. */
  includeEquivalents?: boolean;
  includeSubordinates?: boolean;
  onToggleIncludeEquivalents?: (value: boolean) => void;
  onToggleIncludeSubordinates?: (value: boolean) => void;

  /** When false only read-only batch actions (open, copy, export) are offered. */
  canBatchEdit?: boolean;
  /** When false the replace batch actions are not offered. */
  canBatchReplace?: boolean;
  /** When false the owner-only batch actions are hidden too. */
  isOwner?: boolean;
}
export const ExplorerBox: React.FC<ExplorerBoxProps> = ({
  state,
  dispatch,
  data,
  isQueryFetching,
  isRequestEmpty = false,
  isSearchPending = false,
  queryError,
  onExport,
  stableSignature,
  getCachedEntity,
  onOpenEntityInDetail,
  onOpenEntitiesInDetail,
  onExportJson,
  includeEquivalents = false,
  includeSubordinates = false,
  onToggleIncludeEquivalents = () => {},
  onToggleIncludeSubordinates = () => {},
  canBatchEdit = false,
  canBatchReplace = false,
  isOwner = false,
}) => {
  const isStats = state.view.mode === Explore.EViewMode.Stats;
  // Stats view with no search criteria: show only the prompt, hiding the control
  // bar (label / uuid filters) so nothing competes with the message.
  const isStatsEmpty = isStats && isRequestEmpty;
  const columns = state.view.mode === Explore.EViewMode.Table ? state.view.columns : [];

  const controls = useExplorerControls({
    data,
    getCachedEntity,
    onExport,
    onOpenEntitiesInDetail,
    onExportJson,
    stableSignature,
  });
  const invalidateExplorerQuery = useInvalidateExplorerQuery(stableSignature);
  const queryClient = useQueryClient();

  return (
    <>
      <StyledExplorerColumn>
        {!isStatsEmpty && (
          <ExplorerControlBar
            mode={state.view.mode}
            filters={state.filters}
            dispatch={dispatch}
            isQueryFetching={isQueryFetching}
            selection={
              isStats
                ? undefined
                : {
                    selectedCount: controls.selectedEntityIds.length,
                    isAllCurrentSelected: controls.isAllCurrentSelected,
                    hasPartialSelection: controls.hasPartialSelection,
                    rowsTotal: controls.total,
                    onAllRowsSelect: controls.handleAllRowsSelect,
                    onInvertSelection: controls.handleInvertSelection,
                    setRowLastClicked: controls.setRowLastClicked,
                    batchActionSelected: controls.batchActionSelected,
                    setBatchActionSelected: controls.setBatchActionSelected,
                    onApplyBatchAction: controls.handleApplyBatchAction,
                    isExporting: controls.isExporting,
                    canBatchEdit,
                    canBatchReplace,
                    isOwner,
                  }
            }
            newColumn={
              isStats
                ? undefined
                : {
                    isNewColumnOpen: controls.isNewColumnOpen,
                    setIsNewColumnOpen: controls.setIsNewColumnOpen,
                  }
            }
          />
        )}

        <ResultExpansionBanner
          includeEquivalents={includeEquivalents}
          includeSubordinates={includeSubordinates}
          expansion={data?.expansion}
          hasFilters={state.filters.length > 0}
          onToggleIncludeEquivalents={onToggleIncludeEquivalents}
          onToggleIncludeSubordinates={onToggleIncludeSubordinates}
        />

        <StyledExplorerViewArea>
          {state.view.mode === Explore.EViewMode.Stats ? (
            <ExplorerStats
              stats={state.view.stats}
              dispatch={dispatch}
              values={data?.stats}
              total={data?.total}
              statsEntityLimit={data?.statsEntityLimit}
              isRequestEmpty={isRequestEmpty}
              isSearchPending={isSearchPending}
              isFetching={isQueryFetching}
            />
          ) : (
            <ExplorerTable
              state={state}
              dispatch={dispatch}
              data={data}
              isQueryFetching={isQueryFetching}
              isRequestEmpty={isRequestEmpty}
              isSearchPending={isSearchPending}
              stableSignature={stableSignature}
              queryError={queryError}
              getCachedEntity={getCachedEntity}
              onOpenEntityInDetail={onOpenEntityInDetail}
              selectedEntityIdsSet={controls.selectedEntityIdsSet}
              rowLastClicked={controls.rowLastClicked}
              getEntityIdAtRow={controls.getEntityIdAtRow}
              onRowSelect={controls.handleRowSelect}
              isNewColumnOpen={controls.isNewColumnOpen}
              setIsNewColumnOpen={controls.setIsNewColumnOpen}
            />
          )}
        </StyledExplorerViewArea>
      </StyledExplorerColumn>

      {controls.isBatchModalOpen && (
        <ExplorerTableBatchActionModal
          batchAction={controls.batchActionSelected}
          selectedEntityIds={controls.selectedEntityIds}
          columns={columns}
          onClose={() => controls.setIsBatchModalOpen(false)}
          isExporting={controls.isExporting}
          onExport={async (selectedColumnIds) => {
            if (await controls.handleExport(selectedColumnIds)) {
              controls.setIsBatchModalOpen(false);
            }
          }}
          onClearSelection={controls.clearSelection}
          onSelectOnly={controls.setSelectedEntityIds}
          onApplyAction={() => {
            controls.setIsBatchModalOpen(false);
            queryClient.invalidateQueries({ queryKey: ["entity"] });
            queryClient.invalidateQueries({ queryKey: ["audit"] });
            queryClient.invalidateQueries({ queryKey: ["statement"] });
            queryClient.invalidateQueries({ queryKey: ["territory"] });
            invalidateExplorerQuery();
          }}
        />
      )}
    </>
  );
};

export const MemoizedExplorerBox = React.memo(ExplorerBox);
