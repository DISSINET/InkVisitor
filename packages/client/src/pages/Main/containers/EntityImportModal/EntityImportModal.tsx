import { EntityEnums, RelationEnums, UserEnums } from "@inkvisitor/shared/enums";
import { IEntity } from "@inkvisitor/shared/types";
import {
  Button,
  ButtonGroup,
  CancelButton,
  Checkbox,
  Input,
  Modal,
  Submit,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "components";
import { useUserQuery } from "hooks/react-query";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-toastify";
import { maxTabCount } from "Theme/constants";
import { IcoArrow90DegLeft, IcoFileText } from "Theme/icons";
import {
  addStoredRelations,
  appendsOnly,
  appendTargetsOf,
  appendUndoOf,
  AppendUndo,
  count,
  draftAfterAppend,
  draftFromPlan,
  draftToImportJson,
  errorMessage,
  ImportDraft,
  ImportIssue,
  ImportWriteOutcome,
  issuesWithEntityIds,
  leftOutDrafts,
  listModeFor,
  importDataSource,
  importWriteApi,
  maxImportEntities,
  missingEntityIds,
  missingSynonymGroupIds,
  rebaseAppend,
  replaceEntityId,
  replaceSummary,
  replaceUndoEntityId,
  setAllConflictChoices,
  setConflictChoice,
  settleInBatches,
  storedRelationChanges,
  storedRelationsOf,
  toggleLeftOut,
  undoAppend,
  tabEntities,
  validateImport,
  withLoadedSince,
  withRevertedAppends,
  writeImport,
} from "utils/entityImport";
import { getStoredUserRole } from "utils/userStorage";
import { EntityImportDrafts } from "./EntityImportDrafts";
import { EntityImportIssueList } from "./EntityImportIssueList";
import { EntityImportJsonEditor, EntityImportJsonEditorHandle } from "./EntityImportJsonEditor";
import { EntityImportReplaceSummary } from "./EntityImportReplaceSummary";
import {
  StyledDraftModeHint,
  StyledHiddenFileInput,
  StyledHint,
  StyledInputHint,
  StyledLoadArea,
  StyledOpenInDetail,
  StyledDraftsStep,
  StyledProgress,
  StyledResult,
  StyledResultFailure,
  StyledStep,
} from "./EntityImportModalStyles";

// with a list set to update or replace, Import shows a summary before it writes
type Step = "input" | "drafts" | "summary" | "writing" | "result";

const INPUT_PLACEHOLDER = `[
  {
    "class": "C",
    "labels": ["dog"],
    "detail": "domestic canine",
    "relations": [{ "type": "SCL", "entityIds": ["<superclass id>"] }]
  }
]`;

// the drafts in the import format, in id order: moving a tab is no edit; with
// the edits to stored relations, which the import format leaves out
const draftSnapshot = (draft: ImportDraft) =>
  JSON.stringify([
    [...draftToImportJson(draft)].sort((a, b) =>
      String((a as { id: string }).id).localeCompare(String((b as { id: string }).id)),
    ),
    storedRelationChanges(draft),
  ]);

const entityCount = (amount: number) => count(amount, "entity", "entities");

// resolves once the browser has painted, so a loader set just before shows
// while the synchronous part of a validation runs
const afterPaint = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

// one "append to it", with what undoing it needs
interface AppendRecord {
  undo: AppendUndo;
}

// how many imported entities Import opens in Detail until another count is set
const DEFAULT_DETAIL_OPEN_COUNT = 10;

// the appended entities whose stored relations load at once
const RELATION_LOADS_AT_ONCE = 5;

interface EntityImportModal {
  closeModal: () => void;
  // `detailOpenCount`: how many of the entities, Values not counted, to open
  // in Detail
  onImported: (entities: IEntity[], detailOpenCount: number) => void;
}

export const EntityImportModal: React.FC<EntityImportModal> = ({ closeModal, onImported }) => {
  const [showModal, setShowModal] = useState(false);
  useEffect(() => {
    setShowModal(true);
  }, []);

  const { data: user } = useUserQuery();

  const [step, setStep] = useState<Step>("input");
  const [text, setText] = useState("");
  const [openInDetail, setOpenInDetail] = useState(false);
  // capped by the number of entities that can open
  const [detailOpenChoice, setDetailOpenChoice] = useState(DEFAULT_DETAIL_OPEN_COUNT);
  const [isValidating, setIsValidating] = useState(false);
  const [inputErrors, setInputErrors] = useState<ImportIssue[]>([]);

  const [draft, setDraft] = useState<ImportDraft | null>(null);
  // the drafts as Review opened them, to tell whether they were edited
  const validatedSnapshot = useRef("");
  const [draftErrors, setDraftErrors] = useState<ImportIssue[]>([]);
  // an append checks the appended entities but not their stored relations, so
  // the stale issues of an earlier Import stay, with their way to the current
  // version; one the append reports again is listed once
  const replaceErrorsKeepingStale = (issues: ImportIssue[]) =>
    setDraftErrors((errors) => [
      ...errors.filter(
        (issue) =>
          issue.stale &&
          !issues.some(
            (other) => other.entityId === issue.entityId && other.message === issue.message,
          ),
      ),
      ...issues,
    ]);
  // what Review changed in the input on its own
  const [draftNotes, setDraftNotes] = useState<ImportIssue[]>([]);
  // what the user's appends, undos and moves onto the database version did
  const [draftActions, setDraftActions] = useState<ImportIssue[]>([]);
  // every "append to it" still in the drafts, by stored id
  const [appendRecords, setAppendRecords] = useState<Record<string, AppendRecord>>({});

  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [outcome, setOutcome] = useState<ImportWriteOutcome | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<EntityImportJsonEditorHandle>(null);

  // a write in progress must finish or roll back before the modal can close
  const isWriting = step === "writing";

  // Closing the modal while Import still checks the drafts cancels the
  // import: the check runs on, but nothing is written once it is done.
  const isClosedRef = useRef(false);
  // drafts changed since Review are lost on close, so the user is asked first
  const [showCloseSubmit, setShowCloseSubmit] = useState(false);
  // asking cancels the import as closing does, so no write starts behind the
  // question, which says nothing has been imported
  const isCloseAskedRef = useRef(false);
  const closeNow = () => {
    setShowCloseSubmit(false);
    isClosedRef.current = true;
    closeModal();
  };
  const handleClose = () => {
    if (
      (step === "drafts" || step === "summary") &&
      draft &&
      draftSnapshot(draft) !== validatedSnapshot.current
    ) {
      isCloseAskedRef.current = true;
      setShowCloseSubmit(true);
    } else {
      closeNow();
    }
  };

  const role = getStoredUserRole() as UserEnums.Role;
  const validationContext = () => ({
    role,
    defaultLanguage: user!.options.defaultLanguage,
    source: importDataSource,
  });

  // entities an edit links to are loaded, so Detail can show them as tags
  const requestedIds = useRef(new Set<string>());
  useEffect(() => {
    if (!draft) {
      return;
    }
    const ids = missingEntityIds(draft).filter((id) => !requestedIds.current.has(id));
    if (!ids.length) {
      return;
    }
    ids.forEach((id) => requestedIds.current.add(id));
    importDataSource
      .getEntities(ids)
      .then((found) =>
        setDraft(
          (current) =>
            current && {
              ...current,
              existing: {
                ...current.existing,
                ...Object.fromEntries(found.map((entity) => [entity.id, entity])),
              },
            },
        ),
      )
      .catch(() => ids.forEach((id) => requestedIds.current.delete(id)));
  }, [draft]);

  // the stored synonym groups a draft synonym joins, so Detail shows them whole
  const requestedSynonymIds = useRef(new Set<string>());
  useEffect(() => {
    if (!draft) {
      return;
    }
    const ids = missingSynonymGroupIds(draft).filter((id) => !requestedSynonymIds.current.has(id));
    if (!ids.length) {
      return;
    }
    ids.forEach((id) => requestedSynonymIds.current.add(id));
    Promise.all(
      ids.map(async (id) => {
        const groups = await importDataSource.getForwardRelations(id, RelationEnums.Type.Synonym);
        return [id, groups[0]?.entityIds ?? []] as const;
      }),
    )
      .then((found) =>
        setDraft(
          (current) =>
            current && {
              ...current,
              storedSynonyms: { ...current.storedSynonyms, ...Object.fromEntries(found) },
            },
        ),
      )
      .catch(() => ids.forEach((id) => requestedSynonymIds.current.delete(id)));
  }, [draft]);

  // the stored relations of each appended draft, so Detail shows and edits
  // them: one load per stored entity, which settles to whether its relations
  // reached the drafts
  const relationLoads = useRef(new Map<string, Promise<boolean>>());
  const loadStoredRelations = (ids: string[]) => {
    const settled = settleInBatches(ids, RELATION_LOADS_AT_ONCE, storedRelationsOf);
    const loads = ids.map((id, index) => {
      const load = settled.then((found) => !!found[index]);
      relationLoads.current.set(id, load);
      return load;
    });
    settled.then((found) => {
      // a failed load is asked again at the next edit
      ids.forEach((id, index) => {
        if (!found[index] && relationLoads.current.get(id) === loads[index]) {
          relationLoads.current.delete(id);
        }
      });
      if (!found.some(Boolean)) {
        return;
      }
      setDraft((current) => {
        if (!current) {
          return current;
        }
        const loaded = addStoredRelations(
          current,
          // an append undone while its relations loaded takes none of them
          found
            .filter((_, index) => ids[index] in (current.appends ?? {}))
            .flatMap((relations) => relations ?? []),
        );
        // a synonym folded into a stored cloud is no edit, so unedited
        // drafts stay unedited
        if (draftSnapshot(current) === validatedSnapshot.current) {
          validatedSnapshot.current = draftSnapshot(loaded);
        }
        return loaded;
      });
    });
  };
  useEffect(() => {
    if (!draft) {
      return;
    }
    const ids = Object.keys(draft.appends ?? {}).filter((id) => !relationLoads.current.has(id));
    if (ids.length) {
      loadStoredRelations(ids);
    }
  }, [draft]);

  const handleFileLoad = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // cleared so loading the same file again fires a change
    event.target.value = "";
    if (file) {
      setText(await file.text());
      setInputErrors([]);
    }
  };

  // an error that rests on the database can be fixed there in the meantime, so
  // Review stays on to compare the same text again
  const canValidate = !!text.trim() && !isValidating && !!user;
  const handleValidate = async () => {
    if (!user) {
      return;
    }
    setIsValidating(true);
    try {
      await afterPaint();
      const result = await validateImport(text, validationContext());
      setInputErrors(result.errors);
      if (result.plan) {
        const validatedDraft = draftFromPlan(result.plan);
        validatedSnapshot.current = draftSnapshot(validatedDraft);
        setDraft(validatedDraft);
        setDraftNotes(result.notes);
        setDraftActions([]);
        setDraftErrors([]);
        setStep("drafts");
      }
    } catch (error) {
      setInputErrors([{ message: `Review could not finish: ${errorMessage(error)}` }]);
    } finally {
      setIsValidating(false);
    }
  };

  // the JSON field gets the drafts as they are now, edits included, to be
  // changed or replaced and validated again
  // the JSON field still holds the validated text; going back shows it again
  // and drops the drafts, so edited drafts ask first
  const [showBackSubmit, setShowBackSubmit] = useState(false);
  const handleBackToJson = () => {
    if (draft && draftSnapshot(draft) !== validatedSnapshot.current) {
      setShowBackSubmit(true);
    } else {
      goBackToJson();
    }
  };
  const goBackToJson = () => {
    setShowBackSubmit(false);
    setDraft(null);
    setDraftErrors([]);
    setDraftNotes([]);
    setDraftActions([]);
    setAppendRecords({});
    setInputErrors([]);
    requestedIds.current.clear();
    relationLoads.current.clear();
    requestedSynonymIds.current.clear();
    setStep("input");
  };

  const handleDraftChange = useCallback(
    (change: (current: ImportDraft) => ImportDraft) =>
      setDraft((current) => current && change(current)),
    [],
  );

  const handleToggleLeftOut = (entityId: string) =>
    setDraft((current) => current && toggleLeftOut(current, entityId));

  const handleConflictChoice = (entityId: string, conflictIndex: number, useImported: boolean) =>
    setDraft((current) => current && setConflictChoice(current, entityId, conflictIndex, useImported));
  const handleAllConflictChoices = (useImported: boolean) =>
    setDraft((current) => current && setAllConflictChoices(current, useImported));

  // The draft takes the id of the stored entity everywhere in the drafts, and
  // the drafts are validated again: the draft is merged into the stored
  // entity, the drafts already appended keep their final state.
  const handleAppendTo = async (entityId: string, storedId: string): Promise<boolean> => {
    if (!draft || !user) {
      return false;
    }
    const label = draft.entities.find((entity) => entity.id === entityId)?.labels[0];
    // the left-out drafts skip the validation, so an error in them blocks
    // nothing; draftAfterAppend brings them back unchanged
    setIsValidating(true);
    try {
      await afterPaint();
      const replaced = replaceEntityId(draft, entityId, storedId);
      const json = JSON.stringify(draftToImportJson(replaced));
      const { errors, plan } = await validateImport(json, {
        ...validationContext(),
        appendTargets: appendTargetsOf(draft),
        fromDrafts: true,
        valueCopyIds: draft.valueCopyIds,
        createdIds: replaced.createdIds,
        storedRelationChanges: storedRelationChanges(replaced),
      });
      if (!plan) {
        // the draft keeps its own id, as the append didn't happen
        replaceErrorsKeepingStale(issuesWithEntityIds(draft, errors));
        return false;
      }
      const next = draftAfterAppend(replaced, plan);
      const storedLabel = plan.appends[storedId]?.stored.labels[0];
      // next comes from the draft before the check; what loaded meanwhile joins it
      setDraft((current) => current && withLoadedSince(next, draft, current));
      // the earlier appends' undos follow the draft to its stored id
      setAppendRecords((records) => ({
        ...Object.fromEntries(
          Object.entries(records).map(([id, record]) => [
            id,
            { ...record, undo: replaceUndoEntityId(record.undo, entityId, storedId) },
          ])
        ),
        [storedId]: { undo: appendUndoOf(draft, entityId, storedId) },
      }));
      replaceErrorsKeepingStale([]);
      setDraftActions((actions) => [
        ...actions,
        { label, message: `appended to "${storedLabel}" in the database` },
      ]);
      return true;
    } catch (error) {
      replaceErrorsKeepingStale([
        { message: `Validation could not finish: ${errorMessage(error)}` },
      ]);
      return false;
    } finally {
      setIsValidating(false);
    }
  };

  // the changes made to the draft since the append are lost, so undo asks first
  const [undoSubmitId, setUndoSubmitId] = useState<string | null>(null);
  const undoSubmitRecord = undoSubmitId ? appendRecords[undoSubmitId] : undefined;

  // only the appended draft goes back to how it was; the other drafts keep
  // every change made since
  const handleUndoAppend = (storedId: string) => {
    setUndoSubmitId(null);
    const record = appendRecords[storedId];
    if (!record) {
      return;
    }
    // a move onto the current version may have renamed the stored entity
    const storedLabel = draft?.appends?.[storedId]?.stored.labels[0] ?? storedId;
    setDraft((current) => current && undoAppend(current, record.undo));
    // its stored relations load again if it is appended again
    relationLoads.current.delete(storedId);
    // the other appends' undos follow the draft back to its own id
    setAppendRecords((records) =>
      Object.fromEntries(
        Object.entries(records)
          .filter(([id]) => id !== storedId)
          .map(([id, other]) => [
            id,
            { ...other, undo: replaceUndoEntityId(other.undo, storedId, record.undo.entityId) },
          ]),
      ),
    );
    // the other entities' stale issues stay, with their way to the current version
    setDraftErrors((errors) =>
      errors.filter((issue) => issue.stale && issue.entityId !== storedId),
    );
    setDraftActions((actions) => [
      ...actions,
      {
        label: record.undo.entity.labels[0],
        message: `no longer appended to "${storedLabel}"`,
      },
    ]);
  };

  const labelOf = (entityId: string) =>
    (draft?.entities.find((entity) => entity.id === entityId) ?? draft?.existing[entityId])
      ?.labels[0] ?? entityId;

  // The appended draft moves onto its stored entity and stored relations as
  // the database holds them now; what it can't keep is listed in the notes.
  const handleRebase = async (entityId: string) => {
    if (!draft) {
      return;
    }
    const label = labelOf(entityId);
    const withoutStale = (issues: ImportIssue[]) =>
      issues.filter((issue) => !(issue.stale && issue.entityId === entityId));
    setIsValidating(true);
    try {
      await afterPaint();
      const [[current], relations] = await Promise.all([
        importDataSource.getEntities([entityId]),
        storedRelationsOf(entityId),
      ]);
      if (!current) {
        setDraftErrors((errors) => [
          ...withoutStale(errors),
          {
            entityId,
            label,
            message: `"${label}" is no longer in the database; leave it out, or go back to JSON`,
          },
        ]);
        return;
      }
      const rebased = rebaseAppend(draft, entityId, current, relations, labelOf);
      setDraft(
        (currentDraft) =>
          currentDraft && withLoadedSince(rebased.draft, draft, currentDraft, entityId)
      );
      setDraftErrors(withoutStale);
      setDraftActions((actions) => [
        ...actions,
        { label, entityId, message: "moved onto its current database version" },
        ...rebased.notes.map((message) => ({ label, entityId, message })),
      ]);
    } catch (error) {
      setDraftErrors((errors) => [
        ...errors,
        { message: `The database version could not load: ${errorMessage(error)}` },
      ]);
    } finally {
      setIsValidating(false);
    }
  };

  // Import removes the stored relations the drafts unlinked, so it asks first
  const [showRemoveSubmit, setShowRemoveSubmit] = useState(false);
  const relationChanges = useMemo(
    () => (draft ? storedRelationChanges(draft) : { updated: [], deleted: [] }),
    [draft],
  );
  // With a list set to update or replace, Import first shows what it will do.
  // Both unlink stored relations, so those of every draft that updates or
  // replaces its relations must be in the drafts to be counted.
  const handleCreate = async () => {
    if (!draft) {
      return;
    }
    const leftOut = leftOutDrafts(draft);
    const appendIds = Object.keys(draft.appends ?? {}).filter((id) => !leftOut.has(id));
    if (appendsOnly(draft, appendIds)) {
      if (relationChanges.deleted.length) {
        setShowRemoveSubmit(true);
      } else {
        createDrafts();
      }
      return;
    }
    const replacing = appendIds.filter((id) => listModeFor(draft, id, "relations") !== "append");
    const unrequested = replacing.filter((id) => !relationLoads.current.has(id));
    if (unrequested.length) {
      loadStoredRelations(unrequested);
    }
    setIsValidating(true);
    let loaded: boolean[];
    try {
      loaded = await Promise.all(replacing.map((id) => relationLoads.current.get(id)!));
    } finally {
      setIsValidating(false);
    }
    const failedCount = loaded.filter((isLoaded) => !isLoaded).length;
    if (failedCount) {
      setDraftErrors((errors) => [
        ...errors,
        {
          message: `The stored relations of ${entityCount(failedCount)} could not load, so Import can't count what it unlinks; try Import again.`,
        },
      ]);
      return;
    }
    setStep("summary");
  };
  const summary = useMemo(
    () => (step === "summary" && draft ? replaceSummary(draft, relationChanges) : undefined),
    [step, draft, relationChanges],
  );

  const createDrafts = async () => {
    setShowRemoveSubmit(false);
    if (!draft || !user) {
      return;
    }

    // the edited drafts go through the same checks as pasted JSON; an edit or
    // a closed tab can leave something the import cannot create
    isCloseAskedRef.current = false;
    setIsValidating(true);
    let plan;
    try {
      await afterPaint();
      const result = await validateImport(JSON.stringify(draftToImportJson(draft)), {
        ...validationContext(),
        appendTargets: appendTargetsOf(draft),
        allowAppend: false,
        valueCopyIds: draft.valueCopyIds,
        createdIds: draft.createdIds,
        storedRelationChanges: relationChanges,
      });
      setDraftErrors(issuesWithEntityIds(draft, result.errors));
      plan = result.plan && { ...result.plan, storedRelationChanges: relationChanges };
    } catch (error) {
      setDraftErrors([{ message: `Validation could not finish: ${errorMessage(error)}` }]);
    } finally {
      setIsValidating(false);
    }
    if (!plan || isClosedRef.current || isCloseAskedRef.current) {
      return;
    }

    setStep("writing");
    setProgress({
      done: 0,
      total:
        plan.entities.length +
        plan.relations.length +
        relationChanges.updated.length +
        relationChanges.deleted.length,
    });

    let result: ImportWriteOutcome;
    try {
      result = await writeImport(plan, importWriteApi, (done, total) =>
        setProgress({ done, total }),
      );
    } catch (error) {
      // only the check before the first write can throw; nothing was written
      result = {
        status: "conflict",
        errors: [{ message: `The import could not start: ${errorMessage(error)}` }],
      };
    }

    if (result.status === "created") {
      onImported(plan.entities, detailOpenCount);
      // the Value copies were made by the import, not given in the input
      const copyCount = result.entityIds.filter((id) => draft.valueCopyIds?.includes(id)).length;
      const relations = count(result.relationCount, "relation", "relations");
      const appended = result.appendedIds.length
        ? `, appended to ${entityCount(result.appendedIds.length)}`
        : "";
      const copies = copyCount
        ? `; ${count(copyCount, "Value", "Values")} created`
        : "";
      // an appended entity the drafts add nothing to is not written
      const unchangedCount = plan.entities.filter(
        (entity) => plan.appends[entity.id] && !result.appendedIds.includes(entity.id),
      ).length;
      const unchanged = unchangedCount ? `; ${entityCount(unchangedCount)} unchanged` : "";
      const stored = [
        result.updatedRelationCount ? `${result.updatedRelationCount} changed` : "",
        result.deletedRelationCount ? `${result.deletedRelationCount} unlinked` : "",
      ]
        .filter(Boolean)
        .join(", ");
      toast.info(
        `Imported ${entityCount(result.entityIds.length - copyCount)}${appended}, ${relations}${copies}${unchanged}${
          stored ? `; stored relations: ${stored}` : ""
        }`,
      );
      closeModal();
    } else if (result.status === "conflict") {
      setDraftErrors(result.errors);
      setStep("drafts");
    } else {
      setOutcome(result);
      setStep("result");
      if (result.status === "rolledBack" && result.revertedAppendIds.length) {
        // a failed load leaves them stale, as the database may have changed
        importDataSource
          .getEntities(result.revertedAppendIds)
          .then((current) => setDraft((drafts) => drafts && withRevertedAppends(drafts, current)))
          .catch(() => {});
      }
    }
  };

  const included = useMemo(() => {
    if (!draft) {
      return [];
    }
    const leftOut = leftOutDrafts(draft);
    return tabEntities(draft).filter((entity) => !leftOut.has(entity.id));
  }, [draft]);
  const draftCount = included.length;
  // Values never open in Detail, and Detail holds at most maxTabCount tabs
  const detailOpenMax = Math.min(
    included.filter((entity) => entity.class !== EntityEnums.Class.Value).length,
    maxTabCount
  );
  const detailOpenCount = openInDetail ? Math.min(detailOpenChoice, detailOpenMax) : 0;

  return (
    <Modal
      showModal={showModal}
      // the list, Detail and the append column side by side, up to 1300px,
      // past which Detail only gets wider lines
      width="full"
      maxWidth={1300}
      // the JSON field and the Detail of the drafts fill the height; the
      // result keeps the height of its content
      fullHeight={step === "input" || step === "drafts"}
      narrowGutter
      onClose={isWriting ? undefined : handleClose}
      disableEscapeClose={isWriting}
      disableBgClick
      isLoading={isValidating}
    >
      <ModalHeader
        title="Import entities from JSON"
        onClose={isWriting ? undefined : handleClose}
      />
      {/* only a scrolling body shrinks below its content, so the Detail of the
          drafts fits the window instead of pushing the footer out of it */}
      {/* the drafts stay mounted while writing, so the body keeps its shape */}
      <ModalContent column enableScroll noPadding={step === "drafts" || isWriting}>
        {step === "input" && (
          <StyledStep>
            <StyledLoadArea type="button" onClick={() => fileInputRef.current?.click()}>
              <IcoFileText />
              {"Load a .json file"}
            </StyledLoadArea>
            <EntityImportJsonEditor
              ref={editorRef}
              value={text}
              onChange={setText}
              placeholder={INPUT_PLACEHOLDER}
              onSubmit={() => canValidate && handleValidate()}
            />
            <StyledHiddenFileInput
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileLoad}
            />
            <EntityImportIssueList
              title="Invalid input, nothing was created"
              issues={inputErrors}
              isError
              onSelectOffset={(offset) => editorRef.current?.reveal(offset)}
            />
          </StyledStep>
        )}

        {(step === "drafts" || step === "summary" || isWriting) && draft && (
          <StyledDraftsStep $hidden={step !== "drafts"}>
            {draftCount === 0 && (
              <StyledHint>{"Every entity was left out; there is nothing to create."}</StyledHint>
            )}
            <EntityImportDrafts
              draft={draft}
              onDraftChange={handleDraftChange}
              onToggleLeftOut={handleToggleLeftOut}
              onConflictChoice={handleConflictChoice}
              onAllConflictChoices={handleAllConflictChoices}
              onAppendTo={handleAppendTo}
              undoableAppendIds={Object.keys(appendRecords)}
              onUndoAppend={setUndoSubmitId}
              onRebase={handleRebase}
              errors={draftErrors}
              notes={draftNotes}
              actions={draftActions}
              isHidden={step !== "drafts"}
            />
          </StyledDraftsStep>
        )}

        {summary && <EntityImportReplaceSummary summary={summary} labelOf={labelOf} />}

        {step === "writing" && (
          <StyledProgress>{`Creating ${progress.done}/${progress.total}…`}</StyledProgress>
        )}

        {step === "result" && outcome && outcome.status === "rolledBack" && (
          <StyledResult>
            <StyledResultFailure>{outcome.failure}</StyledResultFailure>
            <p>
              {`Rolled back: ${outcome.entityCount} entities, ${outcome.revertedAppendIds.length} appends, ${outcome.relationCount} relations, ${outcome.storedRelationCount} stored relations put back. Nothing was imported.`}
            </p>
          </StyledResult>
        )}
        {step === "result" && outcome && outcome.status === "rollbackFailed" && (
          <StyledResult>
            <StyledResultFailure>{outcome.failure}</StyledResultFailure>
            <EntityImportIssueList
              title="The rollback could not undo everything. Still in the database:"
              issues={outcome.leftovers.map((leftover) => ({ message: leftover }))}
              isError
            />
          </StyledResult>
        )}
      </ModalContent>

      <ModalFooter spaceBetween={step === "input" || step === "drafts"}>
        {step === "input" && (
          <>
            <StyledInputHint>
              {`Load a .json file or paste up to ${maxImportEntities(role)} entities as a JSON object or array. Detail's JSON section shows this format. An entity whose id is in the database is appended to it.`}
            </StyledInputHint>
            <ButtonGroup>
              <CancelButton onClick={handleClose} />
              <Button
                label="Review"
                color="info"
                disabled={!canValidate}
                onClick={handleValidate}
              />
            </ButtonGroup>
          </>
        )}
        {step === "drafts" && (
          <>
            <Button
              label="back to JSON"
              icon={<IcoArrow90DegLeft />}
              inverted
              disabled={isValidating}
              onClick={handleBackToJson}
            />
            <StyledDraftModeHint>
              {"Draft mode: nothing is saved until Import."}
              <br />
              {"× on a row leaves its entity out; a new entity from a suggester is a draft."}
            </StyledDraftModeHint>
            <ButtonGroup>
              <StyledOpenInDetail>
                <Checkbox
                  label="Open in Detail after import"
                  value={openInDetail && detailOpenMax > 0}
                  disabled={detailOpenMax === 0}
                  tooltipLabel={`Import opens this many of the imported entities in Detail, up to ${maxTabCount}; Values never open`}
                  onChangeFn={setOpenInDetail}
                />
                {detailOpenCount > 0 && (
                  <Input
                    type="number"
                    width={50}
                    value={String(detailOpenCount)}
                    min={1}
                    max={detailOpenMax}
                    changeOnType
                    onChangeFn={(value) => {
                      const count = Number(value);
                      setDetailOpenChoice(
                        Math.min(Math.max(1, Number.isFinite(count) ? count : 1), maxTabCount),
                      );
                    }}
                  />
                )}
              </StyledOpenInDetail>
              <CancelButton onClick={handleClose} />
              <Button
                label={`Import ${entityCount(draftCount)}`}
                color="info"
                disabled={draftCount === 0 || isValidating}
                onClick={handleCreate}
              />
            </ButtonGroup>
          </>
        )}
        {step === "summary" && (
          <ButtonGroup>
            <CancelButton label="Back" onClick={() => setStep("drafts")} />
            <Button
              label="Confirm"
              color="info"
              onClick={() => {
                setStep("drafts");
                createDrafts();
              }}
            />
          </ButtonGroup>
        )}
        {step === "result" && (
          <ButtonGroup>
            {/* the drafts are kept, so the import can be tried again */}
            <CancelButton
              label="Back"
              onClick={() => {
                setOutcome(null);
                setStep("drafts");
              }}
            />
            <Button label="Close" color="info" onClick={handleClose} />
          </ButtonGroup>
        )}
      </ModalFooter>

      <Submit
        title="Back to JSON"
        text="The JSON field shows the input as you pasted it. Your changes in the drafts will be lost."
        submitLabel="Discard changes and go back"
        cancelLabel="Keep editing"
        show={showBackSubmit}
        onSubmit={goBackToJson}
        onCancel={() => setShowBackSubmit(false)}
      />
      <Submit
        title="Remove stored relations"
        text={`The import also removes ${count(
          relationChanges.deleted.length,
          "stored relation",
          "stored relations",
        )} you unlinked${
          relationChanges.updated.length
            ? ` and changes ${count(
                relationChanges.updated.length,
                "stored relation",
                "stored relations",
              )}`
            : ""
        }, in the database.`}
        submitLabel="Import"
        show={showRemoveSubmit}
        onSubmit={createDrafts}
        onCancel={() => setShowRemoveSubmit(false)}
      />
      <Submit
        title="Undo append"
        text={`"${undoSubmitRecord?.undo.entity.labels[0]}" and its relations go back to how they were before the append. Your changes to them since will be lost.`}
        submitLabel="Undo append"
        cancelLabel="Keep editing"
        show={!!undoSubmitRecord}
        onSubmit={() => undoSubmitId && handleUndoAppend(undoSubmitId)}
        onCancel={() => setUndoSubmitId(null)}
      />
      <Submit
        title="Close the import"
        text="Nothing has been imported. Your changes in the drafts will be lost."
        submitLabel="Discard changes and close"
        cancelLabel="Keep editing"
        show={showCloseSubmit}
        onSubmit={closeNow}
        onCancel={() => setShowCloseSubmit(false)}
      />
    </Modal>
  );
};
