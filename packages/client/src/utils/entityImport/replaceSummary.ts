import { Relation } from "@inkvisitor/shared/types";
import { allProps, findProp } from "./appendMerge";
import {
  droppedRelationIds,
  ImportDraft,
  leftOutDrafts,
  replaceUnlinks,
  storedRelationChanges,
} from "./draft";
import { isOwnRelation } from "./relations";
import {
  droppedItems,
  ListMode,
  listModeFor,
  REPLACE_CATEGORIES,
  ReplaceCategory,
} from "./replace";
import { StoredRelationChanges } from "./types";

/** What update or replace does to one kind of stored item. */
export interface ReplaceSummaryLine {
  mode: Exclude<ListMode, "append">;
  category: ReplaceCategory;
  // the relation type, the metaprop type or the resource; none for labels and notes
  keyId?: string;
  // the appended entities it drops stored items of this kind from
  entityCount: number;
  removed: number;
  // what the import gives those entities of this kind
  added: number;
}

export interface ReplaceSummary {
  lines: ReplaceSummaryLine[];
  // the other changes to stored relations: made in Detail or picked in a conflict
  otherUnlinks: number;
  changes: number;
}

/** How many stored items the list modes drop from one appended entity, by list. */
export const replacedCounts = (
  draft: ImportDraft,
  entityId: string
): Record<ReplaceCategory, number> => {
  const append = draft.appends?.[entityId];
  const entity = draft.entities.find((candidate) => candidate.id === entityId);
  const dropped = append && entity ? droppedItems(entity, append) : undefined;
  return {
    relations: [...replaceUnlinks(draft).values()].filter((id) => id === entityId).length,
    props: dropped?.props.length ?? 0,
    references: dropped?.references.length ?? 0,
    labels: dropped?.labels.length ?? 0,
    notes: dropped?.notes.length ?? 0,
  };
};

/** The relations of an appended entity the drafts skip, as stored relations imply them. */
export const skippedImplied = (draft: ImportDraft, entityId: string): Relation.IRelation[] => {
  const dropped = droppedRelationIds(draft);
  const ids = new Set(
    (draft.appends?.[entityId]?.impliedRelations ?? [])
      .map(({ relationId }) => relationId)
      .filter((relationId) => dropped.has(relationId))
  );
  return draft.relations.filter((relation) => ids.has(relation.id));
};

/**
 * What Import does with update or replace on, before it writes: by mode, and
 * by relation type, metaprop type and resource, and for alternative labels
 * and notes. The appended entities left out of the import count for nothing.
 */
export const replaceSummary = (
  draft: ImportDraft,
  changes: StoredRelationChanges = storedRelationChanges(draft)
): ReplaceSummary => {
  const leftOut = leftOutDrafts(draft);
  interface Group {
    mode: ReplaceSummaryLine["mode"];
    category: ReplaceCategory;
    keyId?: string;
    removed: number;
    entityIds: Set<string>;
    addedIds: Set<string>;
  }
  const groups = new Map<string, Group>();
  // an entity's items go to the group of the mode it sets for their list
  const groupOf = (entityId: string, category: ReplaceCategory, keyId?: string): Group => {
    const mode = listModeFor(draft, entityId, category) === "update" ? "update" : "replace";
    const key = `${mode}:${category}:${keyId ?? ""}`;
    if (!groups.has(key)) {
      groups.set(key, {
        mode,
        category,
        keyId,
        removed: 0,
        entityIds: new Set(),
        addedIds: new Set(),
      });
    }
    return groups.get(key)!;
  };
  const remove = (group: Group, entityId: string, count = 1) => {
    group.removed += count;
    group.entityIds.add(entityId);
  };

  const storedRelations = new Map(
    (draft.storedRelations ?? []).map((relation) => [relation.id, relation])
  );
  const unlinks = replaceUnlinks(draft);
  unlinks.forEach((entityId, relationId) => {
    const relation = storedRelations.get(relationId);
    if (relation && !leftOut.has(entityId)) {
      remove(groupOf(entityId, "relations", relation.type), entityId);
    }
  });
  const dropped = droppedRelationIds(draft);
  const sent = draft.relations.filter(
    (relation) => !storedRelations.has(relation.id) && !dropped.has(relation.id)
  );
  groups.forEach((group) =>
    sent
      .filter(
        (relation) =>
          relation.type === group.keyId &&
          [...group.entityIds].some((entityId) => isOwnRelation(relation, entityId))
      )
      .forEach((relation) => group.addedIds.add(relation.id))
  );

  for (const [entityId, append] of Object.entries(draft.appends ?? {})) {
    const entity = draft.entities.find((candidate) => candidate.id === entityId);
    if (!entity || !append.replaced || leftOut.has(entityId)) {
      continue;
    }
    const replaced = droppedItems(entity, append);
    const { stored } = append;
    const storedPropIds = new Set(allProps(stored.props).map((prop) => prop.id));
    const props = allProps(entity.props);
    for (const propId of replaced.props) {
      const typeId = findProp(stored.props, propId)?.type.entityId;
      if (typeId) {
        const group = groupOf(entityId, "props", typeId);
        remove(group, entityId);
        props
          .filter((prop) => prop.type.entityId === typeId && !storedPropIds.has(prop.id))
          .forEach((prop) => group.addedIds.add(prop.id));
      }
    }
    const storedReferenceIds = new Set(stored.references.map((reference) => reference.id));
    for (const referenceId of replaced.references) {
      const resource = stored.references.find(
        (reference) => reference.id === referenceId
      )?.resource;
      if (resource) {
        const group = groupOf(entityId, "references", resource);
        remove(group, entityId);
        entity.references
          .filter(
            (reference) => reference.resource === resource && !storedReferenceIds.has(reference.id)
          )
          .forEach((reference) => group.addedIds.add(reference.id));
      }
    }
    for (const category of ["labels", "notes"] as const) {
      const removed = replaced[category].filter((item) => stored[category].includes(item));
      if (removed.length) {
        const group = groupOf(entityId, category);
        remove(group, entityId, removed.length);
        entity[category]
          .filter((item) => !stored[category].includes(item))
          .forEach((item) => group.addedIds.add(`${entityId}:${item}`));
      }
    }
  }

  return {
    lines: (["update", "replace"] as const).flatMap((mode) =>
      REPLACE_CATEGORIES.flatMap((category) =>
        [...groups.values()]
          .filter((group) => group.mode === mode && group.category === category)
          .map(({ keyId, removed, entityIds, addedIds }) => ({
            mode,
            category,
            keyId,
            entityCount: entityIds.size,
            removed,
            added: addedIds.size,
          }))
      )
    ),
    otherUnlinks: changes.deleted.filter((relation) => !unlinks.has(relation.id)).length,
    changes: changes.updated.length,
  };
};
