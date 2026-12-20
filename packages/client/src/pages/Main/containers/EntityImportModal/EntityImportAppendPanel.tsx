import {
  certaintyDict,
  elvlDict,
  entityStatusDict,
  languageDict,
  logicDict,
  moodDict,
  moodVariantsDict,
  operatorDict,
  partitivityDict,
  virtualityDict,
} from "@inkvisitor/shared/dictionaries";
import { EntityEnums, RelationEnums } from "@inkvisitor/shared/enums";
import { IEntity, Relation } from "@inkvisitor/shared/types";
import { Button } from "components";
import { EntitySuggester, EntityTag } from "components/advanced";
import React from "react";
import {
  activeFieldConflicts,
  activeRelationConflicts,
  AppendConflict,
  appendConflictCount,
  AppendPairWarning,
  count,
  describeSkips,
  findProp,
  ImportDraft,
  listModeFor,
  ListMode,
  ownReplaceCategories,
  pairWarnings,
  PARENT_PATH,
  propConflictId,
  REPLACE_CATEGORIES,
  ReplaceCategory,
  replacedCounts,
  sameEntityBy,
  skippedImplied,
  STALE_ACTION,
} from "utils/entityImport";
import {
  StyledAppendHeading,
  StyledAppendPanel,
  StyledAppendRow,
  StyledAppendRowLabel,
  StyledCandidatesLabel,
  StyledAppendSection,
  StyledAppendSoftWarning,
  StyledAppendStale,
  StyledAppendTag,
  StyledAppendText,
  StyledAppendWarning,
  StyledConflictLines,
  StyledConflictOption,
  StyledConflictSide,
  StyledPairTitle,
  StyledPairValues,
  StyledPairWarning,
} from "./EntityImportModalStyles";
import { EntityImportReplaceModes, REPLACE_NAMES } from "./EntityImportReplaceModes";

const IMPORT_MARKS_HINT =
  "In Detail, a stripe on the left marks what the import adds; a dashed one, a stored relation changed here.";

const STALE_HINT =
  "Changed in the database since the drafts loaded it. The current version keeps what the import adds and the edits made here; a value changed on both sides becomes a conflict.";

const STORED_RELATIONS_HINT =
  "Detail shows its stored relations too; unlinking or changing one is written on Import.";

// a Value is always created, never appended
export const canAppend = (entity: IEntity) => entity.class !== EntityEnums.Class.Value;

// the names of the metaprop modifiers and of their values, as Detail shows them
const MODIFIER_NAMES: Record<string, string> = {
  moodvariant: "mood variant",
  bundleOperator: "bundle operator",
  bundleStart: "bundle start",
  bundleEnd: "bundle end",
};
const modifierName = (modifier: string) =>
  modifier
    .split(".")
    .map((key) => MODIFIER_NAMES[key] ?? key)
    .join(" ");

const MODIFIER_DICTS: Record<string, { value: string; label: string }[]> = {
  elvl: elvlDict,
  certainty: certaintyDict,
  logic: logicDict,
  mood: moodDict,
  moodvariant: moodVariantsDict,
  bundleOperator: operatorDict,
  virtuality: virtualityDict,
  partitivity: partitivityDict,
};

const modifierLine = (modifier: string, value: unknown) =>
  `${modifierName(modifier)}: ${modifierText(modifier, value)}`;

const modifierText = (modifier: string, value: unknown): string => {
  const dict = MODIFIER_DICTS[modifier.split(".").pop()!];
  const nameOf = (item: unknown) =>
    dict?.find((option) => option.value === item)?.label || String(item);
  if (Array.isArray(value)) {
    return value.map(nameOf).join(", ");
  }
  return typeof value === "boolean" ? (value ? "yes" : "no") : nameOf(value);
};

interface EntityImportAppendPanel {
  draft: ImportDraft;
  entity: IEntity;
  // database entities that may be this draft; undefined while searching
  candidates: IEntity[] | undefined;
  // the search for candidates failed, so no list says nothing about duplicates
  searchFailed: boolean;
  onSearchAgain: () => void;
  onConflictChoice: (conflictIndex: number, useImported: boolean) => void;
  onRelationConflictChoice: (conflictIndex: number, useImported: boolean) => void;
  // sets the mode of a list of this appended entity, apart from the batch
  onListModeChange: (category: ReplaceCategory, mode: ListMode) => void;
  onAppendTo: (storedId: string) => void;
  // given for a draft appended in the tabs
  onUndoAppend?: () => void;
  // given while the stored entity or its stored relations changed in the
  // database since the drafts loaded them
  onRebase?: () => void;
}

/**
 * Beside the Detail of a draft: for an appended draft what was skipped and
 * the conflicts to settle, for a new one the database entities it may
 * duplicate, each of which it can be appended to instead.
 */
export const EntityImportAppendPanel: React.FC<EntityImportAppendPanel> = ({
  draft,
  entity,
  candidates,
  searchFailed,
  onSearchAgain,
  onConflictChoice,
  onRelationConflictChoice,
  onListModeChange,
  onAppendTo,
  onUndoAppend,
  onRebase,
}) => {
  const append = draft.appends?.[entity.id];

  if (!canAppend(entity)) {
    return (
      <StyledAppendPanel>
        <StyledAppendText>{"A Value is always created new, never appended."}</StyledAppendText>
      </StyledAppendPanel>
    );
  }

  if (append) {
    const skipped = describeSkips(append.skipped);
    const entityOf = (entityId: string) =>
      draft.entities.find((candidate) => candidate.id === entityId) ?? draft.existing[entityId];
    const labelOf = (entityId: string) => entityOf(entityId)?.labels[0] ?? entityId;
    const tagOf = (entityId: string) => {
      const tagged = entityOf(entityId);
      return tagged ? (
        <EntityTag key={entityId} entity={tagged} fullWidth />
      ) : (
        <StyledAppendText key={entityId}>{entityId || "no value"}</StyledAppendText>
      );
    };
    // a list the entity updates or replaces keeps no stored item beside the
    // input's of its type or resource
    const pairs = pairWarnings(append.stored, entity, sameEntityBy(entityOf)).filter(
      (warning) =>
        listModeFor(draft, entity.id, warning.kind === "prop" ? "props" : "references") === "append"
    );
    const replacedCount = replacedCounts(draft, entity.id);
    const replaced = REPLACE_CATEGORIES.filter((category) => replacedCount[category] > 0)
      .map((category) => count(replacedCount[category], ...REPLACE_NAMES[category]))
      .join(", ");
    const implied = skippedImplied(draft, entity.id);
    // a metaprop by its type and value: metaprop "color" = "red"
    const conflictLabel = (conflict: AppendConflict) => {
      const propId = propConflictId(conflict.path);
      const prop = propId && findProp(entity.props, propId);
      return prop
        ? `metaprop "${labelOf(prop.type.entityId)}" = "${labelOf(prop.value.entityId)}"`
        : conflict.label;
    };
    // a metaprop's differing modifiers, one per line
    const shownConflict = (conflict: AppendConflict, useImported: boolean) =>
      propConflictId(conflict.path) ? (
        <StyledConflictLines>
          {Object.entries(
            (useImported ? conflict.importedValue : conflict.storedValue) as Record<string, unknown>
          ).map(([modifier, value]) => (
            <span key={modifier}>{modifierLine(modifier, value)}</span>
          ))}
        </StyledConflictLines>
      ) : (
        shown(conflict.path, useImported ? conflict.imported : conflict.stored)
      );
    const relationConflicts = activeRelationConflicts(draft, entity.id);
    const conflictCount = appendConflictCount(draft, entity.id);
    // the members besides this entity, with the certainty of an Identification
    const describeRelation = (relation: Relation.IRelation) => {
      const others = relation.entityIds.filter((entityId) => entityId !== entity.id);
      const certainty = (relation as Relation.IIdentification).certainty;
      return `${others.map(labelOf).join(", ")}${
        relation.type === RelationEnums.Type.Identification && certainty
          ? ` (${certaintyDict.find((option) => option.value === certainty)?.label ?? certainty})`
          : ""
      }`;
    };
    // a language and a status show by their names, as Detail shows them
    const shown = (path: string, value: string) =>
      (path === "language"
        ? languageDict.find((language) => language.value === value)?.label
        : path === "status"
          ? entityStatusDict.find((status) => status.value === value)?.label
          : path === PARENT_PATH
            ? labelOf(value)
            : undefined) ?? value;
    return (
      <StyledAppendPanel>
        <StyledAppendSection>
          <EntityImportReplaceModes
            label="This entity:"
            modeOf={(category) => listModeFor(draft, entity.id, category)}
            onChange={onListModeChange}
            ownCategories={ownReplaceCategories(draft, entity.id)}
            onFollowBatch={(category) =>
              onListModeChange(category, listModeFor(draft, undefined, category))
            }
          />
          {replaced && (
            <StyledAppendText>{`Import drops from the stored entity: ${replaced}.`}</StyledAppendText>
          )}
        </StyledAppendSection>
        {implied.length > 0 && (
          <StyledAppendSection>
            <StyledAppendRowLabel>
              {
                "Skipped while a stored relation implies it; update or replace on relations writes it:"
              }
            </StyledAppendRowLabel>
            {implied.map((relation) => (
              <StyledAppendText key={relation.id}>
                {`${Relation.RelationRules[relation.type]?.label ?? relation.type}: ${describeRelation(relation)}`}
              </StyledAppendText>
            ))}
          </StyledAppendSection>
        )}
        {onRebase && (
          <StyledAppendStale>
            {STALE_HINT}
            <Button label={STALE_ACTION} inverted color="primary" onClick={onRebase} />
          </StyledAppendStale>
        )}
        {append.labelMismatch && (
          <StyledAppendWarning>
            {`The id belongs to "${append.stored.labels[0]}" in the database, and none of the imported labels matches it. Check that the id points at the entity you mean.`}
          </StyledAppendWarning>
        )}
        {pairs.length > 0 && (
          <StyledAppendSoftWarning>
            <StyledAppendRowLabel>
              {"Added beside a stored one with another value; check it is meant"}
            </StyledAppendRowLabel>
            {pairs.map((warning: AppendPairWarning, warningIndex) => (
              <StyledPairWarning key={warningIndex}>
                <StyledPairTitle>
                  <StyledConflictSide>
                    {warning.kind === "prop" ? "metaprop" : "reference"}
                  </StyledConflictSide>
                  {[...warning.parentTypeIds, warning.keyId].map(labelOf).join(" › ")}
                </StyledPairTitle>
                <StyledAppendRow $noWrap>
                  <StyledConflictSide>{"stored"}</StyledConflictSide>
                  <StyledPairValues>{warning.storedValueIds.map(tagOf)}</StyledPairValues>
                </StyledAppendRow>
                <StyledAppendRow $noWrap>
                  <StyledConflictSide>{"added"}</StyledConflictSide>
                  <StyledPairValues>{tagOf(warning.addedValueId)}</StyledPairValues>
                </StyledAppendRow>
              </StyledPairWarning>
            ))}
          </StyledAppendSoftWarning>
        )}
        {conflictCount > 0 && (
          <>
            <StyledAppendHeading>
              {`Conflicts (${conflictCount}): pick what to keep`}
            </StyledAppendHeading>
            {activeFieldConflicts(draft, entity.id).map(({ conflict, index: conflictIndex }) => (
              <StyledAppendSection key={conflict.path}>
                <StyledAppendRowLabel>{conflictLabel(conflict)}</StyledAppendRowLabel>
                {[false, true].map((useImported) => (
                  <StyledConflictOption
                    key={String(useImported)}
                    type="button"
                    $selected={conflict.useImported === useImported}
                    aria-pressed={conflict.useImported === useImported}
                    onClick={() => onConflictChoice(conflictIndex, useImported)}
                  >
                    <StyledConflictSide>{useImported ? "import" : "stored"}</StyledConflictSide>
                    {shownConflict(conflict, useImported)}
                  </StyledConflictOption>
                ))}
              </StyledAppendSection>
            ))}
            {relationConflicts.map(({ conflict, index }) => {
              const imported = draft.relations.find(
                (relation) => relation.id === conflict.importedId
              )!;
              return (
                <StyledAppendSection key={conflict.importedId}>
                  <StyledAppendRowLabel>
                    {Relation.RelationRules[imported.type]?.label ?? imported.type}
                  </StyledAppendRowLabel>
                  {[false, true].map((useImported) => (
                    <StyledConflictOption
                      key={String(useImported)}
                      type="button"
                      $selected={conflict.useImported === useImported}
                      aria-pressed={conflict.useImported === useImported}
                      onClick={() => onRelationConflictChoice(index, useImported)}
                    >
                      <StyledConflictSide>{useImported ? "import" : "stored"}</StyledConflictSide>
                      {(useImported ? [imported] : conflict.stored)
                        .map(describeRelation)
                        .join("; ")}
                    </StyledConflictOption>
                  ))}
                </StyledAppendSection>
              );
            })}
          </>
        )}
        <StyledAppendSection>
          <StyledAppendText>
            {`Appends to "${append.stored.labels[0]}" in the database.`}
          </StyledAppendText>
          {onUndoAppend && (
            <Button label="undo append" inverted color="primary" onClick={onUndoAppend} />
          )}
        </StyledAppendSection>
        <StyledAppendSection>
          {skipped && (
            <>
              <StyledAppendRowLabel>{"Already stored, skipped:"}</StyledAppendRowLabel>
              <StyledAppendText>{skipped}</StyledAppendText>
            </>
          )}
          <StyledAppendRowLabel>{STORED_RELATIONS_HINT}</StyledAppendRowLabel>
          <StyledAppendRowLabel>{IMPORT_MARKS_HINT}</StyledAppendRowLabel>
        </StyledAppendSection>
      </StyledAppendPanel>
    );
  }

  const isDraft = (entityId: string) => draft.entities.some((candidate) => candidate.id === entityId);

  return (
    <StyledAppendPanel>
      {searchFailed && (
        <StyledAppendSection>
          <StyledAppendText>
            {"The search for this entity in the database failed."}
          </StyledAppendText>
          <StyledAppendRow>
            <Button label="search again" inverted color="primary" onClick={onSearchAgain} />
          </StyledAppendRow>
        </StyledAppendSection>
      )}
      {candidates && candidates.length > 0 && (
        <StyledAppendSection>
          <StyledCandidatesLabel>{"Possibly already in the database:"}</StyledCandidatesLabel>
          {candidates.map((candidate) => (
            <StyledAppendRow key={candidate.id} $noWrap>
              <StyledAppendTag>
                <EntityTag entity={candidate} fullWidth />
              </StyledAppendTag>
              <Button
                label="append to it"
                inverted
                color="primary"
                onClick={() => onAppendTo(candidate.id)}
              />
            </StyledAppendRow>
          ))}
        </StyledAppendSection>
      )}
      <StyledAppendSection>
        <StyledAppendRowLabel>{"Append to another database entity instead:"}</StyledAppendRowLabel>
        <EntitySuggester
          categoryTypes={[entity.class]}
          disableCreate
          disableTemplatesAccept
          reuseDroppedValue
          placeholder="pick the entity"
          onPicked={(picked) => {
            if (!isDraft(picked.id)) {
              onAppendTo(picked.id);
            }
          }}
        />
      </StyledAppendSection>
    </StyledAppendPanel>
  );
};
