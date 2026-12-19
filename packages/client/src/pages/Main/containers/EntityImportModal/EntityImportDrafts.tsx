import { UserEnums } from "@inkvisitor/shared/enums";
import { EntityEditing, EntityEditingContext } from "hooks";
import { EntityDetail } from "../EntityDetailBox/EntityDetail/EntityDetail";
import { IEntity } from "@inkvisitor/shared/types";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  buildDraftDetail,
  createDraftWrites,
  addDraftEntity,
  ImportDraft,
  ImportIssue,
  importMarksOf,
  leftOutDrafts,
  removedFromProtocols,
  searchCandidates,
  setRelationConflictChoice,
  replacesFor,
  setReplaceMode,
  tabEntities,
} from "utils/entityImport";
import { getStoredUserRole } from "utils/userStorage";
import { getEntityLabel } from "utils/utils";
import { canAppend, EntityImportAppendPanel } from "./EntityImportAppendPanel";
import { EntityImportDraftList, groupDrafts, readListWidth } from "./EntityImportDraftList";
import { EntityImportLeftOutPanel } from "./EntityImportLeftOutPanel";
import { EntityImportIssueList } from "./EntityImportIssueList";
import {
  StyledDraftBody,
  StyledDraftDetail,
  StyledDraftIssues,
  StyledDraftNotes,
  StyledDrafts,
  StyledReplaceBar,
} from "./EntityImportModalStyles";
import { EntityImportReplaceModes } from "./EntityImportReplaceModes";

// Detail decides its narrow layout from the width of this element
const DRAFT_DETAIL_ELEMENT_ID = "entity-import-draft-detail";

interface EntityImportDrafts {
  draft: ImportDraft;
  onDraftChange: (update: (draft: ImportDraft) => ImportDraft) => void;
  // leaves the entity out of the import, or brings it back
  onToggleLeftOut: (entityId: string) => void;
  onConflictChoice: (entityId: string, conflictIndex: number, useImported: boolean) => void;
  // settles every conflict of the import to the stored or the imported value
  onAllConflictChoices: (useImported: boolean) => void;
  // resolves to whether the draft became an append to the stored entity
  onAppendTo: (entityId: string, storedId: string) => Promise<boolean>;
  // the stored ids of the appends made in the tabs, which can be undone
  undoableAppendIds: string[];
  onUndoAppend: (storedId: string) => void;
  // moves an appended draft onto its stored entity as the database holds it now
  onRebase: (entityId: string) => void;
  errors: ImportIssue[];
  notes: ImportIssue[];
  // what the user's appends, undos and moves onto the database version did
  actions: ImportIssue[];
  // hidden while the import writes, kept mounted to keep its state
  isHidden?: boolean;
}

/**
 * The entities of an import as a list, the selected one shown and edited in
 * Detail. Every edit stays in the draft until the import creates the entities.
 */
export const EntityImportDrafts: React.FC<EntityImportDrafts> = ({
  draft,
  onDraftChange,
  onToggleLeftOut,
  onConflictChoice,
  onAllConflictChoices,
  onAppendTo,
  undoableAppendIds,
  onUndoAppend,
  onRebase,
  errors,
  notes,
  actions,
  isHidden = false,
}) => {
  const tabs = useMemo(() => tabEntities(draft), [draft]);
  // the first row of the list, where the selection goes when it has none
  const firstId = () => groupDrafts(tabs)[0]?.[1][0]?.id;
  const [selectedId, setSelectedId] = useState<string | undefined>(firstId);
  const [sideWidth, setSideWidth] = useState(readListWidth);

  // the import id of each draft appended in the tabs, by stored id
  const appendedFrom = useRef<Record<string, string>>({});

  // an undone append gives the draft its import id back; a draft left out
  // hands the selection to the first row
  useEffect(() => {
    if (!tabs.some((entity) => entity.id === selectedId)) {
      const restoredId = selectedId && appendedFrom.current[selectedId];
      setSelectedId(tabs.some((entity) => entity.id === restoredId) ? restoredId : firstId());
    }
  }, [tabs, selectedId]);

  const leftOut = useMemo(() => leftOutDrafts(draft), [draft]);
  // the caret of either list of notes opens and closes both
  const [notesExpanded, setNotesExpanded] = useState(true);
  const toggleNotes = () => setNotesExpanded((expanded) => !expanded);

  // every draft opened in the Detail counts as reviewed
  const [reviewedIds, setReviewedIds] = useState(() => new Set<string>());
  useEffect(() => {
    if (selectedId && !reviewedIds.has(selectedId)) {
      setReviewedIds((current) => new Set(current).add(selectedId));
    }
  }, [selectedId]);
  const labelOf = (entityId: string) => {
    const entity = draft.entities.find((candidate) => candidate.id === entityId);
    return entity ? getEntityLabel(entity) : entityId;
  };

  const errorIds = useMemo(
    () =>
      new Set(
        errors.flatMap((issue) => (issue.entityId ? [issue.entityId] : []))
      ),
    [errors]
  );

  const right = [UserEnums.Role.Admin, UserEnums.Role.Owner].includes(
    getStoredUserRole() as UserEnums.Role
  )
    ? UserEnums.RoleMode.Admin
    : UserEnums.RoleMode.Write;

  // Detail edits the drafts: its writes change the draft, its suggesters and
  // drop zones create nothing, and it leaves out what needs a stored entity
  const writes = useMemo(() => createDraftWrites(onDraftChange), [onDraftChange]);
  const draftEntityIds = useMemo(
    () => new Set(draft.entities.map((entity) => entity.id)),
    [draft.entities]
  );
  const editing = useMemo<EntityEditing>(
    () => ({
      writes,
      unstoredEntityIds: draftEntityIds,
      createsEntities: false,
      offersStoredEntityFeatures: false,
      hostElementId: DRAFT_DETAIL_ELEMENT_ID,
      // a double click on the tag of another draft opens that draft; a Value
      // copy has no row to open
      openUnstored: (entityId: string) => {
        if (tabs.some((entity) => entity.id === entityId)) {
          setSelectedId(entityId);
        }
      },
      // a new entity is one more draft; the Detail stays where the user
      // created it, such as at a metaprop
      createDraft: (entity: IEntity) => {
        onDraftChange((current) => addDraftEntity(current, entity));
      },
      // a left-out draft is not imported, so nothing can point at it
      drafts: draft.entities.filter((entity) => !leftOut.has(entity.id)),
      // a left-out appended draft stays in the database, so links to it stay
      notImportedIds: new Set([...leftOut.keys()].filter((id) => !draft.appends?.[id])),
      importMarks: selectedId ? importMarksOf(draft, selectedId) : undefined,
    }),
    [writes, draftEntityIds, onDraftChange, draft, selectedId, tabs, leftOut]
  );

  const detail = useMemo(
    () => (selectedId ? buildDraftDetail(draft, selectedId, right) : undefined),
    [draft, selectedId, right]
  );
  const selected = tabs.find((entity) => entity.id === selectedId);

  // A new draft is searched by its labels for an entity already in the
  // database when its tab is first opened. The search outlives a tab switch,
  // so its results are kept by draft id; it is dropped only when the drafts
  // close.
  const [candidates, setCandidates] = useState<Record<string, IEntity[]>>({});
  const searchedIds = useRef(new Set<string>());
  // drafts whose search failed; they are searched again only on request
  const [failedSearchIds, setFailedSearchIds] = useState<Set<string>>(new Set());
  const isMounted = useRef(true);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);
  const searchFor = (entity: IEntity) => {
    searchedIds.current.add(entity.id);
    setFailedSearchIds((current) => {
      const next = new Set(current);
      next.delete(entity.id);
      return next;
    });
    searchCandidates(entity).then(
      (found) => {
        if (isMounted.current) {
          setCandidates((current) => ({
            ...current,
            [entity.id]: found,
          }));
        }
      },
      () => {
        searchedIds.current.delete(entity.id);
        if (isMounted.current) {
          setFailedSearchIds((current) => new Set(current).add(entity.id));
        }
      }
    );
  };
  useEffect(() => {
    if (
      !selected ||
      !canAppend(selected) ||
      draft.appends?.[selected.id] ||
      searchedIds.current.has(selected.id) ||
      failedSearchIds.has(selected.id)
    ) {
      return;
    }
    searchFor(selected);
  }, [selected, draft.appends, failedSearchIds]);

  // the draft takes the id of the stored entity, so its row stays selected
  const handleAppendTo = async (entityId: string, storedId: string) => {
    if (await onAppendTo(entityId, storedId)) {
      appendedFrom.current[storedId] = entityId;
      setSelectedId(storedId);
    }
  };

  return (
    <EntityEditingContext.Provider value={editing}>
      <StyledDrafts>
        {(errors.length > 0 || notes.length > 0 || actions.length > 0) && (
          <StyledDraftIssues>
            <EntityImportIssueList
              title="Invalid input, nothing was created"
              issues={errors}
              isError
              onSelectEntity={setSelectedId}
            />
            {(notes.length > 0 || actions.length > 0) && (
              <StyledDraftNotes>
                <div>
                  <EntityImportIssueList
                    title="Notes on the import"
                    issues={notes}
                    collapsible
                    isExpanded={notesExpanded}
                    onToggle={toggleNotes}
                  />
                </div>
                <div>
                  <EntityImportIssueList
                    title="Your actions"
                    issues={actions}
                    collapsible
                    isExpanded={notesExpanded}
                    onToggle={toggleNotes}
                  />
                </div>
              </StyledDraftNotes>
            )}
          </StyledDraftIssues>
        )}

        {Object.keys(draft.appends ?? {}).length > 0 && (
          <StyledReplaceBar>
            <EntityImportReplaceModes
              label="Appended entities:"
              replaces={(category) => replacesFor(draft, undefined, category)}
              onChange={(category, replace) =>
                onDraftChange((current) => setReplaceMode(current, category, replace))
              }
            />
          </StyledReplaceBar>
        )}

        <StyledDraftBody $sideWidth={sideWidth}>
          <EntityImportDraftList
            draft={draft}
            entities={tabs}
            errorIds={errorIds}
            selectedId={selectedId}
            onSelect={setSelectedId}
            leftOut={leftOut}
            labelOf={labelOf}
            onToggleLeftOut={onToggleLeftOut}
            reviewedIds={reviewedIds}
            onAllConflictChoices={onAllConflictChoices}
            width={sideWidth}
            onWidthChange={setSideWidth}
            isHidden={isHidden}
          />

          <StyledDraftDetail id={DRAFT_DETAIL_ELEMENT_ID}>
            {detail && (
              <EntityDetail
                key={detail.id}
                detailId={detail.id}
                entity={detail}
                error={null}
                isFetching={false}
              />
            )}
          </StyledDraftDetail>

          {selected && leftOut.has(selected.id) && (
            <EntityImportLeftOutPanel
              entity={selected}
              leftOut={leftOut}
              isAppended={selected.id in (draft.appends ?? {})}
              protocolTerritoryIds={removedFromProtocols(draft, selected.id)}
              labelOf={labelOf}
              onToggleLeftOut={onToggleLeftOut}
              onSelect={setSelectedId}
            />
          )}
          {selected && !leftOut.has(selected.id) && (
            <EntityImportAppendPanel
              draft={draft}
              entity={selected}
              // a stored entity another draft was appended to since the
              // search is a draft now, and no candidate
              candidates={candidates[selected.id]?.filter(
                (candidate) => !draftEntityIds.has(candidate.id)
              )}
              searchFailed={failedSearchIds.has(selected.id)}
              onSearchAgain={() => searchFor(selected)}
              onConflictChoice={(conflictIndex, useImported) =>
                onConflictChoice(selected.id, conflictIndex, useImported)
              }
              onRelationConflictChoice={(conflictIndex, useImported) =>
                onDraftChange((current) =>
                  setRelationConflictChoice(current, selected.id, conflictIndex, useImported)
                )
              }
              onReplaceModeChange={(category, replace) =>
                onDraftChange((current) => setReplaceMode(current, category, replace, selected.id))
              }
              onAppendTo={(storedId) => handleAppendTo(selected.id, storedId)}
              onUndoAppend={
                undoableAppendIds.includes(selected.id)
                  ? () => onUndoAppend(selected.id)
                  : undefined
              }
              onRebase={
                errors.some((issue) => issue.stale && issue.entityId === selected.id)
                  ? () => onRebase(selected.id)
                  : undefined
              }
            />
          )}
        </StyledDraftBody>
      </StyledDrafts>
    </EntityEditingContext.Provider>
  );
};
