import { EntityEnums, RelationEnums, UserEnums } from "@inkvisitor/shared/enums";
import { IEntity, IProp, ITerritory } from "@inkvisitor/shared/types";
import { v4 as uuidv4 } from "uuid";
import {
  AppendInfo,
  emptySkips,
  isStale,
  keepStoredIds,
  labelsDiffer,
  mergeIntoStored,
  PARENT_PATH,
  sameEntityBy,
  withStoredIds,
} from "./appendMerge";
import { unlinkEntity } from "./draft";
import {
  className,
  isPlainObject,
  parentTerritoryId,
  quote,
  setAtPath,
  staleMessage,
  unique,
} from "./helpers";
import { normalizeEntities } from "./normalizeEntities";
import { parseImportInput } from "./parse";
import {
  collectEntityRefs,
  validateBatchIds,
  validateEntityRefs,
} from "./references";
import { isOwnRelation, normalizeRelationItems, relationKey, validateRelations } from "./relations";
import { REPLACE_CATEGORIES } from "./replace";
import { validateTerritories } from "./territories";
import {
  ImportDataSource,
  ImportIssue,
  ImportValidation,
  maxImportEntities,
  StoredRelationChanges,
} from "./types";

/** Issues grouped by entity in input order; issues of no single entity last. */
const byEntity = (issues: ImportIssue[]): ImportIssue[] =>
  [...issues].sort(
    (a, b) => (a.entityIndex ?? Infinity) - (b.entityIndex ?? Infinity)
  );

export interface ImportValidationContext {
  role: UserEnums.Role;
  defaultLanguage: EntityEnums.Language;
  source: ImportDataSource;
  // Entities the drafts already append to, as stored when they were merged.
  // Their input is the final state of the entity, merged no more.
  appendTargets?: Record<string, IEntity>;
  // false: a taken id not among appendTargets is an error, not a new append
  allowAppend?: boolean;
  // The input was written from the drafts, where every field holds a value,
  // given or a default, so no field counts as set by the user in a merge.
  fromDrafts?: boolean;
  // Values the drafts made for slots naming a stored Value; they stand in for
  // the stored Value and don't count toward the entity limit
  valueCopyIds?: string[];
  // drafts made in the app, which don't count toward the entity limit either
  createdIds?: string[];
  // the stored relations the drafts unlink or edit; the relation checks see
  // the database as Import leaves it
  storedRelationChanges?: StoredRelationChanges;
}

/** Ids of every entity the stored version of an entity points at. */
const storedRefIds = (stored: IEntity): Set<string> =>
  new Set(collectEntityRefs([{ index: 0, entity: stored, rawRelations: [] }]).map((ref) => ref.id));

const collectStoredPropPaths = (
  stored: IProp[],
  imported: IProp[],
  path: string,
  paths: Set<string>
) => {
  imported.forEach((prop, propIndex) => {
    const match = stored.find(
      (candidate) =>
        candidate.type.entityId === prop.type.entityId &&
        candidate.value.entityId === prop.value.entityId
    );
    if (!match) {
      return;
    }
    const propPath = `${path}[${propIndex}]`;
    paths.add(`${propPath}.type.entityId`);
    paths.add(`${propPath}.value.entityId`);
    collectStoredPropPaths(match.children, prop.children, `${propPath}.children`, paths);
  });
};

/**
 * Paths of the imported entity's refs that sit in a metaprop, reference or
 * territory field the stored entity already holds. A ref to an id the stored
 * entity uses elsewhere is new and checked like any other.
 */
const storedRefPaths = (stored: IEntity, imported: IEntity): Set<string> => {
  const paths = new Set<string>();
  collectStoredPropPaths(stored.props, imported.props, "props", paths);
  imported.references.forEach((reference, referenceIndex) => {
    if (
      stored.references.some(
        (candidate) =>
          candidate.resource === reference.resource && candidate.value === reference.value
      )
    ) {
      paths.add(`references[${referenceIndex}].resource`);
      paths.add(`references[${referenceIndex}].value`);
    }
  });
  const parentId = parentTerritoryId(imported);
  if (parentId && parentId === parentTerritoryId(stored)) {
    paths.add(PARENT_PATH);
  }
  const storedProtocol = (stored as ITerritory).data?.protocol as unknown as
    | Record<string, string | string[]>
    | undefined;
  const importedProtocol = (imported as ITerritory).data?.protocol as unknown as
    | Record<string, string | string[]>
    | undefined;
  for (const [key, value] of Object.entries(importedProtocol ?? {})) {
    const storedValue = storedProtocol?.[key];
    const storedIds = Array.isArray(storedValue) ? storedValue : [storedValue];
    if (Array.isArray(value)) {
      value.forEach((id, idIndex) => {
        if (storedIds.includes(id)) {
          paths.add(`data.protocol.${key}[${idIndex}]`);
        }
      });
    } else if (storedIds.includes(value)) {
      paths.add(`data.protocol.${key}`);
    }
  }
  return paths;
};

/**
 * Runs every check on the pasted text and, when nothing blocks the import,
 * returns the plan of what gets created. All errors are collected; the checks
 * never stop at the first one.
 */
export const validateImport = async (
  text: string,
  context: ImportValidationContext
): Promise<ImportValidation> => {
  const parsed = parseImportInput(
    text,
    maxImportEntities(context.role),
    new Set([...(context.valueCopyIds ?? []), ...(context.createdIds ?? [])])
  );
  if (parsed.errors.length) {
    return { errors: parsed.errors, notes: [], plan: null };
  }

  const normalized = normalizeEntities(parsed.items, {
    defaultLanguage: context.defaultLanguage,
  });
  const notes = [...normalized.notes];

  // the entities lose their links to a left-out statement, so they can still
  // be created
  const leftOutIds = new Set(normalized.leftOutIds);
  const entities = normalized.entities.map((item) => {
    let entity = item.entity;
    const changes: string[] = [];
    leftOutIds.forEach((leftOutId) => {
      const unlinked = unlinkEntity(entity, leftOutId, undefined);
      entity = unlinked.entity;
      changes.push(...unlinked.changes);
    });
    if (changes.length) {
      notes.push({
        entityIndex: item.index,
        label: entity.labels[0],
        message: `${changes.join(", ")} (they pointed at a left-out statement)`,
      });
    }
    return { ...item, entity };
  });

  const relationItems = normalizeRelationItems(entities);
  relationItems.items = relationItems.items.filter((item) => {
    if (!item.relation.entityIds.some((entityId) => leftOutIds.has(entityId))) {
      return true;
    }
    notes.push({
      entityIndex: item.ownerIndex,
      label: entities.find((candidate) => candidate.index === item.ownerIndex)?.entity.labels[0],
      path: item.path,
      message: "removed, it pointed at a left-out statement",
    });
    return false;
  });
  notes.push(...relationItems.notes);

  const batchIds = unique(entities.map(({ entity }) => entity.id));
  const batch = new Map<string, IEntity>();
  entities.forEach(({ entity }) => batch.has(entity.id) || batch.set(entity.id, entity));

  // one request answers both which input ids are taken and which referenced
  // entities exist
  let refs = collectEntityRefs(entities);
  const referencedIds = unique([
    ...refs.map((ref) => ref.id),
    ...relationItems.items.flatMap((item) => item.relation.entityIds),
  ]).filter((entityId) => !batch.has(entityId));
  const requestedIds = unique([...batchIds, ...referencedIds]);
  const found = requestedIds.length ? await context.source.getEntities(requestedIds) : [];

  // the stored entity an input entity is appended to: the one the drafts
  // loaded, or the one found under its id; a Value is never appended
  const appendedTo = (issue: ImportIssue) => {
    const entity = entities.find((item) => item.index === issue.entityIndex)?.entity;
    if (!entity || entity.class === EntityEnums.Class.Value) {
      return undefined;
    }
    const stored =
      context.appendTargets?.[entity.id] ?? found.find((candidate) => candidate.id === entity.id);
    return stored?.class === entity.class ? { entity, stored } : undefined;
  };
  // an appended entity carries the references of its stored entity, and
  // Detail saves a reference with no resource yet; the import leaves those
  // as stored
  const keptEmptyResource = (issue: ImportIssue) => {
    const index = issue.path?.match(/^references\[(\d+)\]\.resource$/)?.[1];
    const target = index !== undefined ? appendedTo(issue) : undefined;
    const reference = target?.entity.references[Number(index)];
    return (
      !!target &&
      !!reference &&
      !reference.resource &&
      target.stored.references.some(
        (candidate) => !candidate.resource && candidate.value === reference.value
      )
    );
  };
  // the root territory has no parent, and an append keeps the stored parent
  const keptNoParent = (issue: ImportIssue) => {
    const stored = issue.path === "data.parent" ? appendedTo(issue)?.stored : undefined;
    return stored?.class === EntityEnums.Class.Territory && !(stored as ITerritory).data.parent;
  };
  const errors = [
    ...normalized.errors.filter((issue) => !keptEmptyResource(issue) && !keptNoParent(issue)),
    ...relationItems.errors,
  ];

  // A Value is never appended: an input Value with a taken id is created under
  // a new id, and the links of the input to it follow.
  const newValueIds = new Map<string, string>();
  for (const stored of found) {
    if (batch.get(stored.id)?.class === EntityEnums.Class.Value) {
      newValueIds.set(stored.id, uuidv4());
    }
  }
  if (newValueIds.size) {
    entities.forEach((item) => {
      const newId = newValueIds.get(item.entity.id);
      if (newId) {
        notes.push({
          entityIndex: item.index,
          label: item.entity.labels[0],
          path: "id",
          message: `the id is in the database, so the Value gets a new id ${quote(newId)}; a Value is never appended`,
        });
        item.entity.id = newId;
      }
    });
    refs.forEach((ref) => {
      const newId = newValueIds.get(ref.id);
      if (newId) {
        const owner = entities.find((item) => item.index === ref.entityIndex)!;
        setAtPath(owner.entity, ref.path, newId);
      }
    });
    relationItems.items.forEach(({ relation }) => {
      relation.entityIds = relation.entityIds.map(
        (entityId) => newValueIds.get(entityId) ?? entityId
      );
    });
    newValueIds.forEach((newId, oldId) => {
      batch.set(newId, batch.get(oldId)!);
      batch.delete(oldId);
    });
    refs = collectEntityRefs(entities);
  }

  const existing = new Map(
    found.filter((entity) => !batch.has(entity.id)).map((entity) => [entity.id, entity])
  );

  // An input entity with a taken id is appended to the stored entity.
  const appendTargets = context.appendTargets ?? {};
  const itemById = new Map(entities.map((item) => [item.entity.id, item]));
  const takenIds = new Set<string>();
  const appends: Record<string, AppendInfo> = {};
  // appended by this validation, merged with the stored entity below
  const toMerge = new Set<string>();
  for (const stored of found.filter((entity) => batch.has(entity.id))) {
    const item = itemById.get(stored.id)!;
    const report = (path: string, message: string) =>
      errors.push({ entityIndex: item.index, label: item.entity.labels[0], path, message });
    const known = appendTargets[stored.id];
    if (known) {
      // an append never writes the class, so a class changed in Detail is refused
      if (item.entity.class !== known.class) {
        report(
          "class",
          `${quote(stored.labels[0])} is a ${className(known.class)} in the database; an appended entity keeps its class`
        );
      }
      if (isStale(known, stored)) {
        errors.push({
          entityIndex: item.index,
          label: item.entity.labels[0],
          path: "id",
          message: staleMessage(quote(stored.labels[0])),
          stale: true,
        });
      }
      appends[stored.id] = { stored: known, conflicts: [], skipped: emptySkips() };
    } else if (context.allowAppend === false) {
      takenIds.add(stored.id);
    } else if (stored.class !== item.entity.class) {
      report(
        "class",
        `${quote(stored.labels[0])} with this id is a ${className(stored.class)} in the database; the import appends only to an entity of the same class`
      );
    } else if (stored.isTemplate) {
      report("id", `${quote(stored.labels[0])} is a template; the import can't append to it`);
    } else if (
      stored.class === EntityEnums.Class.Territory &&
      !parentTerritoryId(stored) &&
      parentTerritoryId(item.entity)
    ) {
      report("data.parent", 'the root territory has no parent; leave "parent" out');
    } else {
      appends[stored.id] = { stored, conflicts: [], skipped: emptySkips() };
      toMerge.add(stored.id);
    }
  }
  // an appended draft whose stored entity was deleted meanwhile would be
  // created again under its id
  for (const [storedId, known] of Object.entries(appendTargets)) {
    const item = itemById.get(storedId);
    if (item && !found.some((entity) => entity.id === storedId)) {
      errors.push({
        entityIndex: item.index,
        label: item.entity.labels[0],
        path: "id",
        message: `${quote(known.labels[0])} is no longer in the database; leave it out, or go back to JSON`,
      });
    }
  }
  const appendIds = new Set(Object.keys(appends));

  // what the stored entity already points at was checked when it was saved
  const storedRefsByOwner = new Map(
    Object.entries(appends).map(([entityId, { stored }]) => [entityId, storedRefIds(stored)])
  );
  const ownerIdByIndex = new Map(entities.map((item) => [item.index, item.entity.id]));
  const storedPathsByIndex = new Map(
    entities
      .filter((item) => appends[item.entity.id])
      .map((item) => [item.index, storedRefPaths(appends[item.entity.id].stored, item.entity)])
  );
  const newRefs = refs.filter((ref) => !storedPathsByIndex.get(ref.entityIndex)?.has(ref.path));

  // the entities the stored entities point at, so Detail shows them and the
  // merge can compare Values by their text
  const storedRefsToLoad = unique(
    [...toMerge].flatMap((entityId) => [...storedRefsByOwner.get(entityId)!])
  ).filter((entityId) => !batch.has(entityId) && !existing.has(entityId));
  if (storedRefsToLoad.length) {
    (await context.source.getEntities(storedRefsToLoad)).forEach((entity) =>
      existing.set(entity.id, entity)
    );
  }

  errors.push(...validateBatchIds(entities, takenIds));
  errors.push(...validateEntityRefs(newRefs, batch, existing));

  // A stored territory that moves can land in its own branch, which only the
  // stored territories above the input's parents show. They load up to the
  // root, one level per request.
  const storedTerritories = new Map<string, IEntity>();
  const moves = entities.some(({ entity }) => {
    const stored = appends[entity.id]?.stored;
    return !!stored && parentTerritoryId(entity) !== parentTerritoryId(stored);
  });
  const aboveInput = (territories: IEntity[]) =>
    unique(territories.map((territory) => parentTerritoryId(territory) ?? "")).filter(
      (id) => id && !batch.has(id) && !storedTerritories.has(id)
    );
  let level = moves ? aboveInput(entities.map(({ entity }) => entity)) : [];
  while (level.length) {
    const toLoad = level.filter((id) => !existing.has(id));
    const loaded = [
      ...level.flatMap((id) => existing.get(id) ?? []),
      ...(toLoad.length ? await context.source.getEntities(toLoad) : []),
    ].filter((entity) => entity.class === EntityEnums.Class.Territory);
    loaded.forEach((territory) => storedTerritories.set(territory.id, territory));
    level = aboveInput(loaded);
  }
  const territories = validateTerritories(entities, context.role, storedTerritories);
  errors.push(...territories.errors);

  const relations = await validateRelations(
    relationItems.items,
    entities,
    existing,
    context.source,
    appendIds,
    context.storedRelationChanges,
    // Import checks the drafts as they are, with no choice left to make
    context.allowAppend !== false
  );
  errors.push(...relations.errors);
  notes.push(...relations.notes);

  if (errors.length) {
    return { errors: byEntity(errors), notes: byEntity(notes), plan: null };
  }

  for (const { appendedId, relationId, stored } of relations.conflicts) {
    const append = appends[appendedId];
    append.relationConflicts = [
      ...(append.relationConflicts ?? []),
      { importedId: relationId, stored, useImported: false },
    ];
  }
  for (const { appendedId, relationId, via } of relations.implied) {
    const append = appends[appendedId];
    append.impliedRelations = [...(append.impliedRelations ?? []), { relationId, via }];
  }
  // the members of the stored relations a conflict shows
  const conflictMembers = unique(
    relations.conflicts.flatMap(({ stored }) => stored.flatMap((relation) => relation.entityIds))
  ).filter((entityId) => !batch.has(entityId) && !existing.has(entityId));
  if (conflictMembers.length) {
    (await context.source.getEntities(conflictMembers)).forEach((entity) =>
      existing.set(entity.id, entity)
    );
  }

  // A stored Value is never reused: a metaprop or reference that names one
  // gets its own copy, with the labels of the original, as a drop into the
  // slot in Detail makes one. The copies are created with the batch.
  const valueCopies: IEntity[] = [];
  // the input entity each copy was made for
  const copyOwnerIndex = new Map<string, number>();
  for (const ref of newRefs) {
    const source = existing.get(ref.id);
    if (source?.class !== EntityEnums.Class.Value) {
      continue;
    }
    const copy = normalizeEntities([{ class: EntityEnums.Class.Value, labels: source.labels }], {
      defaultLanguage: context.defaultLanguage,
    }).entities[0].entity;
    const owner = itemById.get(ownerIdByIndex.get(ref.entityIndex)!)!.entity;
    setAtPath(owner, ref.path, copy.id);
    valueCopies.push(copy);
    copyOwnerIndex.set(copy.id, ref.entityIndex);
    notes.push({
      entityIndex: ref.entityIndex,
      label: ref.label,
      path: ref.path,
      message: `Value ${quote(source.labels[0])} gets a new id ${quote(copy.id)}; a stored Value is never reused`,
    });
  }

  const entityById = new Map<string, IEntity>([
    ...existing,
    ...valueCopies.map((copy) => [copy.id, copy] as const),
    ...batch,
  ]);
  const same = sameEntityBy((entityId) => entityById.get(entityId));
  const merged = new Map<string, IEntity>();
  for (const item of entities) {
    const stored = appends[item.entity.id]?.stored;
    if (!stored) {
      continue;
    }
    if (toMerge.has(item.entity.id)) {
      const raw = parsed.items[item.index - 1] as Record<string, unknown>;
      const given = context.fromDrafts
        ? {}
        : {
            language: raw.language !== undefined,
            logicalType: isPlainObject(raw.data) && raw.data.logicalType !== undefined,
            props: raw.props,
          };
      const result = mergeIntoStored(stored, item.entity, same, given);
      merged.set(item.entity.id, result.entity);
      appends[item.entity.id].conflicts = result.conflicts;
      appends[item.entity.id].skipped = result.skipped;
      const { labels, notes } = item.entity;
      appends[item.entity.id].input = {
        labels,
        notes,
        ...withStoredIds(stored, item.entity, same),
      };
      // the drafts hold every list, so there an empty one counts as left out,
      // and so do labels with no alternative one
      appends[item.entity.id].omittedLists = REPLACE_CATEGORIES.filter((list) => {
        const value = raw[list];
        return context.fromDrafts
          ? !(Array.isArray(value) && value.length > (list === "labels" ? 1 : 0))
          : value === undefined;
      });
      // the drafts' own append was picked by the user, the input's id was not
      appends[item.entity.id].labelMismatch =
        !context.fromDrafts && labelsDiffer(stored.labels, item.entity.labels);
    } else {
      merged.set(item.entity.id, keepStoredIds(stored, item.entity));
    }
  }

  relations.skipped.forEach((item) => {
    const ownerId = ownerIdByIndex.get(item.ownerIndex)!;
    const appendedId = appends[ownerId]
      ? ownerId
      : item.relation.entityIds.find((entityId) => appends[entityId]);
    if (appendedId) {
      appends[appendedId].skipped.relations++;
    }
    // each appended entity the relation is its own of keeps it in replace mode
    if (item.relation.type !== RelationEnums.Type.Synonym) {
      item.relation.entityIds
        .filter((entityId) => appends[entityId] && isOwnRelation(item.relation, entityId))
        .forEach((entityId) => {
          const append = appends[entityId];
          append.heldRelationKeys = [
            ...(append.heldRelationKeys ?? []),
            relationKey(item.relation),
          ];
        });
    }
  });

  const finalEntities = [...valueCopies, ...territories.ordered.map(({ entity }) => entity)].map(
    (entity) => merged.get(entity.id) ?? entity
  );

  // Values of the input that only skipped metaprops or references used are
  // not created
  const stillUsed = new Set([
    ...collectEntityRefs(
      finalEntities.map((entity, position) => ({ index: position, entity, rawRelations: [] }))
    ).map((ref) => ref.id),
    ...relations.relations.flatMap((relation) => relation.entityIds),
  ]);
  const valueOwners: [string, number][] = [
    ...newRefs
      .filter((ref) => batch.get(ref.id)?.class === EntityEnums.Class.Value)
      .map((ref) => [ref.id, ref.entityIndex] as [string, number]),
    ...copyOwnerIndex,
  ];
  const unusedValueIds = new Set<string>();
  for (const [valueId, ownerIndex] of valueOwners) {
    // a Value two skipped slots used is counted once
    if (unusedValueIds.has(valueId)) {
      continue;
    }
    const ownerId = ownerIdByIndex.get(ownerIndex)!;
    if (toMerge.has(ownerId) && !appendIds.has(valueId) && !stillUsed.has(valueId)) {
      unusedValueIds.add(valueId);
      appends[ownerId].skipped.values++;
    }
  }

  return {
    errors,
    notes: byEntity(notes),
    plan: {
      entities: finalEntities.filter((entity) => !unusedValueIds.has(entity.id)),
      relations: relations.relations,
      existingEntities: Object.fromEntries(existing),
      valueCopyIds: valueCopies
        .filter((copy) => !unusedValueIds.has(copy.id))
        .map((copy) => copy.id),
      appends,
    },
  };
};
