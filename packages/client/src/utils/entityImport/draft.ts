import { EntityEnums, RelationEnums, UserEnums } from "@inkvisitor/shared/enums";
import {
  IEntity,
  IProp,
  IReference,
  IResponseDetail,
  ITerritory,
  Relation,
} from "@inkvisitor/shared/types";
import { EntityWrites, ImportMarks, LOCAL_WRITE_RESPONSE } from "hooks/useEntityEditing";
import { v4 as uuidv4 } from "uuid";
import {
  allProps,
  AppendInfo,
  applyConflictChoice,
  findProp,
  PARENT_PATH,
  propConflictId,
} from "./appendMerge";
import { buildEntityJson } from "./entityJson";
import { count, getAtPath, isPlainObject, sameJson, setAtPath, unique } from "./helpers";
import { normalizeEntities } from "./normalizeEntities";
import { collectEntityRefs } from "./references";
import { isOwnRelation, relationKey } from "./relations";
import { appliedListMode, ReplaceModes, replacedRelations, syncReplacedFields } from "./replace";
import { ImportIssue, ImportPlan, StoredRelationChanges } from "./types";

/**
 * The entities of an import while they are edited in the modal, before any of
 * them exists in the database. Relations are kept in one list, since a
 * relation between two drafts belongs to both.
 */
export interface ImportDraft {
  entities: IEntity[];
  relations: Relation.IRelation[];
  // database entities the drafts refer to, for showing them as tags
  existing: Record<string, IEntity>;
  // the stored synonym group of each database entity in a draft synonym
  // relation (empty: it has none), loaded after the drafts open; Detail shows
  // the whole group the relation will join, but only the draft relation is
  // written, and the server merges the groups
  storedSynonyms?: Record<string, string[]>;
  // Values made for slots naming a stored Value: like a copy Detail makes on a
  // drop, they get no tab, show in their slot and are created only while a
  // draft still points at them
  valueCopyIds?: string[];
  // drafts made in the drafts by a suggester or the create modal; the app's
  // own checks made them, so only the input counts toward the entity limit
  createdIds?: string[];
  // drafts whose id is taken: the stored entity with what the import adds;
  // their relations here are only the new ones
  appends?: Record<string, AppendInfo>;
  // drafts the user left out of the import; they keep their place and their
  // links, and come back when switched on again
  leftOutIds?: string[];
  // The stored relations of the appended drafts as loaded. `relations` holds
  // them too, under the same ids, as Detail edits them; the import writes the
  // difference, see storedRelationChanges, and never sends them as new.
  storedRelations?: Relation.IRelation[];
  // the lists the appends replace instead of adding to
  replaceModes?: ReplaceModes;
}

export const draftFromPlan = (plan: ImportPlan): ImportDraft =>
  withConflictRelations(
    {
      entities: plan.entities,
      relations: plan.relations,
      existing: plan.existingEntities,
      valueCopyIds: plan.valueCopyIds,
      appends: plan.appends,
    },
    plan
  );

/** The stored entities the drafts append to, as they were when merged. */
export const appendTargetsOf = (draft: ImportDraft): Record<string, IEntity> =>
  Object.fromEntries(
    Object.entries(draft.appends ?? {}).map(([entityId, append]) => [entityId, append.stored])
  );

/**
 * The drafts with one entity id replaced by another wherever it appears: as an
 * entity's own id, in metaprops, references, territory data, relations, the
 * parent conflicts of appended territories and the input of appended drafts.
 */
export const replaceEntityId = (draft: ImportDraft, fromId: string, toId: string): ImportDraft => {
  const swap = (id: string) => (id === fromId ? toId : id);
  const swapProps = (props: IProp[]): IProp[] =>
    props.map((prop) => ({
      ...prop,
      type: { ...prop.type, entityId: swap(prop.type.entityId) },
      value: { ...prop.value, entityId: swap(prop.value.entityId) },
      children: swapProps(prop.children),
    }));
  const swapReferences = (references: IReference[]): IReference[] =>
    references.map((reference) => ({
      ...reference,
      resource: swap(reference.resource),
      value: swap(reference.value),
    }));
  const swapData = (entity: IEntity) => {
    if (entity.class !== EntityEnums.Class.Territory) {
      return entity.data;
    }
    const { parent, protocol } = (entity as ITerritory).data;
    return {
      ...entity.data,
      ...(parent ? { parent: { ...parent, territoryId: swap(parent.territoryId) } } : {}),
      ...(protocol
        ? {
            protocol: Object.fromEntries(
              Object.entries(protocol).map(([key, value]) => [
                key,
                Array.isArray(value) ? value.map(swap) : swap(value as string),
              ])
            ),
          }
        : {}),
    };
  };
  return {
    ...draft,
    entities: draft.entities.map((entity) => ({
      ...entity,
      id: swap(entity.id),
      props: swapProps(entity.props),
      references: swapReferences(entity.references),
      data: swapData(entity),
    })),
    relations: draft.relations.map((relation) => ({
      ...relation,
      entityIds: relation.entityIds.map(swap),
    })),
    createdIds: draft.createdIds?.map(swap),
    leftOutIds: draft.leftOutIds?.map(swap),
    // a parent conflict ends when its imported parent becomes the stored one
    appends:
      draft.appends &&
      Object.fromEntries(
        Object.entries(draft.appends).map(([id, append]) => [
          id,
          {
            ...append,
            input: append.input && {
              ...append.input,
              props: swapProps(append.input.props),
              references: swapReferences(append.input.references),
            },
            conflicts: append.conflicts.flatMap((conflict) => {
              if (conflict.path !== PARENT_PATH) {
                return [conflict];
              }
              const imported = swap(conflict.imported);
              return imported === conflict.stored
                ? []
                : [{ ...conflict, imported, importedValue: imported }];
            }),
          },
        ])
      ),
  };
};

// `kept` with the items of `found` it has no item of the same key of; none when it gains none
const gained = <T>(
  kept: T[] | undefined,
  found: T[],
  keyOf: (item: T) => string
): T[] | undefined => {
  const known = new Set(kept?.map(keyOf));
  const fresh = found.filter((item) => !known.has(keyOf(item)));
  return fresh.length ? [...(kept ?? []), ...fresh] : undefined;
};

/**
 * The drafts validated again after one was appended to a stored entity. The
 * copies of stored Values come back as Values of the input and keep being
 * copies; the drafts appended before keep their settled conflicts. The
 * validation skips the left-out drafts, so they come back from `previous` as
 * they were, with their relations and the Values they use. The validation
 * drops a Value only a left-out draft still uses, such as one of a metaprop
 * the append found stored.
 */
export const draftAfterAppend = (previous: ImportDraft, plan: ImportPlan): ImportDraft => {
  const leftOut = leftOutDrafts(previous);
  const planIds = new Set(plan.entities.map((entity) => entity.id));
  const leftOutEntities = previous.entities.filter(
    (entity) => !planIds.has(entity.id) && leftOut.has(entity.id)
  );
  const leftOutRefs = new Set(
    collectEntityRefs(
      leftOutEntities.map((entity, position) => ({
        index: position + 1,
        entity,
        rawRelations: [],
      }))
    ).map((ref) => ref.id)
  );
  const leftOutValues = previous.entities.filter(
    (entity) =>
      !planIds.has(entity.id) &&
      entity.class === EntityEnums.Class.Value &&
      leftOutRefs.has(entity.id)
  );
  const kept = [...leftOutEntities, ...leftOutValues];
  const ids = new Set([...planIds, ...kept.map((entity) => entity.id)]);

  // a relation the validation got changed or not at all, see sentRelation,
  // comes back as it was and replaces what the validation made of it
  const leftOutRelations = previous.relations.filter(
    (relation) => sentRelation(previous, leftOut, relation) !== relation
  );
  const sentAs = (relation: Relation.IRelation) =>
    sentRelation(previous, leftOut, relation)?.entityIds ?? [];
  // a relation the validation returns as it was sent keeps its id, so the
  // undo of an append finds it even once Detail has changed its members
  const sentIds = new Map(
    previous.relations
      .filter((relation) => sentRelation(previous, leftOut, relation) === relation)
      .map((relation): [string, string] => [relationKey(relation), relation.id])
  );
  const relations = plan.relations
    .filter(
      (relation) =>
        !leftOutRelations.some(
          (original) =>
            original.type === relation.type &&
            sentAs(original).length === relation.entityIds.length &&
            sentAs(original).every((id) => relation.entityIds.includes(id))
        )
    )
    .map((relation) => ({ ...relation, id: sentIds.get(relationKey(relation)) ?? relation.id }));
  const finalIds = new Map(
    plan.relations.map((relation) => [
      relation.id,
      sentIds.get(relationKey(relation)) ?? relation.id,
    ])
  );
  // the relation conflicts and the implied relations the validation found,
  // under the ids the relations keep
  const foundConflicts = (entityId: string) =>
    (plan.appends[entityId]?.relationConflicts ?? []).map((conflict) => ({
      ...conflict,
      importedId: finalIds.get(conflict.importedId) ?? conflict.importedId,
    }));
  const foundImplied = (entityId: string) =>
    (plan.appends[entityId]?.impliedRelations ?? []).map((implied) => ({
      ...implied,
      relationId: finalIds.get(implied.relationId) ?? implied.relationId,
    }));

  // the drafts appended before keep their settled conflicts and gain those
  // the validation found new, such as a relation stored meanwhile, and the
  // relations it found stored already
  const keptAppends = Object.entries(previous.appends ?? {})
    .filter(([id]) => id in plan.appends || leftOut.has(id))
    .map(([id, append]): [string, AppendInfo] => {
      const relationConflicts = gained(
        append.relationConflicts,
        foundConflicts(id),
        (conflict) => conflict.importedId
      );
      const impliedRelations = gained(
        append.impliedRelations,
        foundImplied(id),
        (implied) => implied.relationId
      );
      const heldRelationKeys = gained(
        append.heldRelationKeys,
        plan.appends[id]?.heldRelationKeys ?? [],
        (key) => key
      );
      return [
        id,
        {
          ...append,
          ...(relationConflicts && { relationConflicts }),
          ...(impliedRelations && { impliedRelations }),
          ...(heldRelationKeys && { heldRelationKeys }),
        },
      ];
    });
  const foundAppends = Object.fromEntries(
    Object.entries(plan.appends).map(([id, append]): [string, AppendInfo] => [
      id,
      {
        ...append,
        ...(append.relationConflicts ? { relationConflicts: foundConflicts(id) } : {}),
        ...(append.impliedRelations ? { impliedRelations: foundImplied(id) } : {}),
      },
    ])
  );
  const next = draftFromPlan(plan);
  // the replace modes reach the draft appended now
  return syncReplacedFields(
    withConflictRelations(
      {
        ...next,
        entities: [...next.entities, ...kept],
        relations: [...relations, ...leftOutRelations],
        existing: { ...previous.existing, ...next.existing },
        valueCopyIds: [
          ...(previous.valueCopyIds ?? []).filter((id) => ids.has(id)),
          ...plan.valueCopyIds,
        ],
        appends: { ...foundAppends, ...Object.fromEntries(keptAppends) },
        storedSynonyms: previous.storedSynonyms,
        createdIds: previous.createdIds?.filter((id) => ids.has(id)),
        leftOutIds: previous.leftOutIds?.filter((id) => ids.has(id)),
        storedRelations: previous.storedRelations,
        replaceModes: previous.replaceModes,
      },
      plan
    )
  );
};

const isStoredRelation = (draft: ImportDraft, relationId: string) =>
  !!draft.storedRelations?.some((relation) => relation.id === relationId);

/**
 * The relation conflicts of an appended draft whose imported relation the
 * drafts still hold. Unlinking it in Detail ends the conflict, so the stored
 * relations stay.
 */
const heldRelationConflicts = (draft: ImportDraft, entityId: string, relationIds?: Set<string>) => {
  const conflicts = draft.appends?.[entityId]?.relationConflicts ?? [];
  if (!conflicts.length) {
    return [];
  }
  const held = relationIds ?? new Set(draft.relations.map((relation) => relation.id));
  return conflicts.flatMap((conflict, index) =>
    held.has(conflict.importedId) ? [{ conflict, index }] : []
  );
};

/**
 * The relation conflicts of an appended draft left for the user to settle;
 * a draft that updates or replaces its relations settles them to the import.
 */
export const activeRelationConflicts = (draft: ImportDraft, entityId: string) =>
  appliedListMode(draft, entityId, "relations") === "append"
    ? heldRelationConflicts(draft, entityId)
    : [];

/**
 * The field conflicts of an appended draft, without those on a metaprop
 * deleted in Detail.
 */
export const activeFieldConflicts = (draft: ImportDraft, entityId: string) => {
  const entity = draft.entities.find((candidate) => candidate.id === entityId);
  return (draft.appends?.[entityId]?.conflicts ?? []).flatMap((conflict, index) => {
    const propId = propConflictId(conflict.path);
    return !propId || (entity && findProp(entity.props, propId)) ? [{ conflict, index }] : [];
  });
};

/** The conflicts of an appended draft left to look at, of fields and of relations. */
export const appendConflictCount = (draft: ImportDraft, entityId: string): number =>
  activeFieldConflicts(draft, entityId).length + activeRelationConflicts(draft, entityId).length;

interface RelationDrops {
  dropped: Set<string>;
  // the stored relations unlinked as a draft updates or replaces its
  // relations, each with that draft
  replaced: Map<string, string>;
}

// the drops are asked for once per relation, by a draft that doesn't change
const relationDropsCache = new WeakMap<ImportDraft, RelationDrops>();
/**
 * The relations Import leaves out. An imported relation whose conflict keeps
 * the stored ones is not sent, and neither is one that stored relations still
 * imply; the stored ones a conflict settled to the import takes the place of
 * are unlinked, and so are those the list modes drop, see replacedRelations.
 */
const relationDropsOf = (draft: ImportDraft): RelationDrops => {
  let drops = relationDropsCache.get(draft);
  if (!drops) {
    const present = new Set(draft.relations.map((relation) => relation.id));
    const losers = new Set<string>();
    const replaced = new Map<string, string>();
    for (const entityId of Object.keys(draft.appends ?? {})) {
      const replaces = appliedListMode(draft, entityId, "relations") !== "append";
      for (const { conflict } of heldRelationConflicts(draft, entityId, present)) {
        if (!conflict.useImported && !replaces) {
          losers.add(conflict.importedId);
          continue;
        }
        for (const relation of conflict.stored) {
          losers.add(relation.id);
          if (replaces && !replaced.has(relation.id)) {
            replaced.set(relation.id, entityId);
          }
        }
      }
    }
    replacedRelations(draft, losers).forEach((entityId, relationId) =>
      replaced.set(relationId, entityId)
    );
    const dropped = new Set([...losers, ...replaced.keys()]);
    // an implied relation is skipped while one of the stored relations that
    // imply it stays
    Object.values(draft.appends ?? {})
      .flatMap((append) => append.impliedRelations ?? [])
      .filter(({ via }) => via.some(({ id }) => present.has(id) && !dropped.has(id)))
      .forEach(({ relationId }) => dropped.add(relationId));
    drops = { dropped, replaced };
    relationDropsCache.set(draft, drops);
  }
  return drops;
};

export const droppedRelationIds = (draft: ImportDraft): Set<string> =>
  relationDropsOf(draft).dropped;

/**
 * The stored relations Import unlinks because an appended draft updates or
 * replaces its relations, each with that draft.
 */
export const replaceUnlinks = (draft: ImportDraft): Map<string, string> =>
  relationDropsOf(draft).replaced;

/**
 * Adds the stored relations of an appended draft, loaded once it is appended,
 * so Detail shows and edits them. A relation loaded before stays as it is,
 * edited or unlinked: two appended drafts can share one.
 */
export const addStoredRelations = (
  draft: ImportDraft,
  relations: Relation.IRelation[]
): ImportDraft => {
  const known = new Set(
    [...(draft.storedRelations ?? []), ...draft.relations].map((relation) => relation.id)
  );
  const added = relations.filter(
    (relation, index) =>
      !known.has(relation.id) && relations.findIndex((other) => other.id === relation.id) === index
  );
  return foldSynonymsIntoStored(
    added.length
      ? {
          ...draft,
          relations: [...draft.relations, ...added],
          storedRelations: [...(draft.storedRelations ?? []), ...added],
        }
      : draft
  );
};

/**
 * The drafts with the stored relations that the relation conflicts and the
 * implied relations of the validation name. Import unlinks a stored relation
 * only through the drafts' stored relations, and those of an appended draft
 * load in the background, so these join at once: a pick of the import counts
 * before the load ends, and an implied relation is skipped from the start.
 */
const withConflictRelations = (draft: ImportDraft, plan: ImportPlan): ImportDraft => {
  const stored = Object.values(plan.appends).flatMap((append) => [
    ...(append.relationConflicts ?? []).flatMap((conflict) => conflict.stored),
    ...(append.impliedRelations ?? []).flatMap((implied) => implied.via),
  ]);
  return stored.length ? addStoredRelations(draft, stored) : draft;
};

/**
 * Moves the members of each synonym of the import that shares a member with a
 * stored synonym into the stored one, and drops it. The server keeps one
 * synonym group per entity and merges such groups on save, so the drafts show
 * the one group the import writes, as an edit of the stored relation.
 */
const foldSynonymsIntoStored = (draft: ImportDraft): ImportDraft => {
  const isSynonym = (relation: Relation.IRelation) => relation.type === RelationEnums.Type.Synonym;
  let next = draft;
  for (const relation of draft.relations.filter(
    (candidate) => isSynonym(candidate) && !isStoredRelation(draft, candidate.id)
  )) {
    const into = next.relations.find(
      (candidate) =>
        isSynonym(candidate) &&
        isStoredRelation(draft, candidate.id) &&
        candidate.entityIds.some((id) => relation.entityIds.includes(id))
    );
    if (into) {
      next = deleteDraftRelation(
        updateDraftRelation(next, into.id, {
          entityIds: unique([...into.entityIds, ...relation.entityIds]),
        }),
        relation.id
      );
    }
  }
  return next;
};

/**
 * The draft that a step waiting on the server computed from `base`, with what
 * loaded into the drafts while it waited: entities, synonym groups and stored
 * relations, which the step itself never removes. The relations of
 * `reloadedId` are left out, as the step loaded them again itself.
 */
export const withLoadedSince = (
  next: ImportDraft,
  base: ImportDraft,
  current: ImportDraft,
  reloadedId?: string
): ImportDraft => {
  const addedKeys = <T>(now: Record<string, T> = {}, before: Record<string, T> = {}) =>
    Object.fromEntries(Object.entries(now).filter(([key]) => !(key in before)));
  const baseStoredIds = new Set((base.storedRelations ?? []).map((relation) => relation.id));
  const loadedRelations = (current.storedRelations ?? []).filter(
    (relation) =>
      !baseStoredIds.has(relation.id) && !(reloadedId && relation.entityIds.includes(reloadedId))
  );
  return addStoredRelations(
    {
      ...next,
      existing: { ...addedKeys(current.existing, base.existing), ...next.existing },
      storedSynonyms: {
        ...addedKeys(current.storedSynonyms, base.storedSynonyms),
        ...next.storedSynonyms,
      },
    },
    loadedRelations
  );
};

/**
 * Takes the new `updatedAt` of the appended entities a rolled-back import put
 * back: the rollback's own update moved it, so the retry would find them
 * changed. One that holds anything else than the drafts loaded stays stale.
 */
export const withRevertedAppends = (draft: ImportDraft, current: IEntity[]): ImportDraft => {
  // the rollback sets a data key the append filled back to null, which can
  // leave an object of nulls where the loaded entity had no key at all
  const withoutEmpty = (value: unknown): unknown => {
    if (!isPlainObject(value)) {
      return value;
    }
    const kept = Object.entries(value)
      .map(([key, item]): [string, unknown] => [key, withoutEmpty(item)])
      .filter(([, item]) => item !== null && !(isPlainObject(item) && !Object.keys(item).length));
    return Object.fromEntries(kept);
  };
  const comparable = (entity: IEntity) => ({
    ...entity,
    data: withoutEmpty(entity.data),
    updatedAt: undefined,
  });
  const reverted = current.filter((entity) => {
    const append = draft.appends?.[entity.id];
    return append && sameJson(comparable(append.stored), comparable(entity));
  });
  return reverted.length
    ? {
        ...draft,
        appends: {
          ...draft.appends,
          ...Object.fromEntries(
            reverted.map((entity) => {
              const append = draft.appends![entity.id];
              return [
                entity.id,
                { ...append, stored: { ...append.stored, updatedAt: entity.updatedAt } },
              ];
            })
          ),
        },
      }
    : draft;
};

/**
 * The stored relations the drafts unlinked or edited. A synonym cloud loses
 * its left-out new members and keeps its left-out appended ones, as a cloud of
 * the import does, and goes when fewer than two are left. It stays as it is
 * stored when the drafts add or remove a left-out appended member. Any other
 * relation with a left-out member is left as it is stored: a left-out appended
 * draft keeps its stored state, and a left-out new draft can't be linked to.
 */
export const storedRelationChanges = (draft: ImportDraft): StoredRelationChanges => {
  const leftOut = leftOutDrafts(draft);
  const touchesLeftOut = (relation: Relation.IRelation) =>
    relation.entityIds.some((id) => leftOut.has(id));
  const holds = (relation: Relation.IRelation | undefined, id: string) =>
    relation?.entityIds.includes(id) ?? false;
  const current = new Map(draft.relations.map((relation) => [relation.id, relation]));
  const changes: StoredRelationChanges = { deleted: [], updated: [] };
  const noteLeftOutOwner = (relation: Relation.IRelation) => {
    const owners = relation.entityIds.filter((id) => id in (draft.appends ?? {}));
    if (owners.length && owners.every((id) => leftOut.has(id))) {
      changes.leftOutOwners = { ...changes.leftOutOwners, [relation.id]: owners[0] };
    }
  };
  const dropped = droppedRelationIds(draft);
  for (const before of draft.storedRelations ?? []) {
    let after = dropped.has(before.id) ? undefined : current.get(before.id);
    const cloud = Relation.RelationRules[(after ?? before).type]?.cloudType;
    if (after && cloud) {
      const kept = after.entityIds.filter((id) => !isRemoved(draft, leftOut, id));
      after = kept.length < 2 ? undefined : { ...after, entityIds: kept };
    }
    const skipped = cloud
      ? [...leftOut.keys()].some((id) => holds(before, id) !== holds(after, id))
      : touchesLeftOut(before) || (after && touchesLeftOut(after));
    if (skipped) {
      continue;
    }
    if (!after) {
      changes.deleted.push(before);
      noteLeftOutOwner(before);
      continue;
    }
    const stored = before as unknown as Record<string, unknown>;
    const changed = Object.fromEntries(
      Object.entries(after).filter(
        ([key, value]) => key !== "id" && JSON.stringify(value) !== JSON.stringify(stored[key])
      )
    ) as Partial<Relation.IRelation>;
    if (Object.keys(changed).length) {
      changes.updated.push({ before, changes: changed });
      noteLeftOutOwner(before);
    }
  }
  return changes;
};

const propIds = (props: IProp[]): string[] => allProps(props).map((prop) => prop.id);

/**
 * What the append of this draft adds to the stored entity, as the draft is
 * now; undefined for a draft that is not appended.
 */
export const importMarksOf = (draft: ImportDraft, entityId: string): ImportMarks | undefined => {
  const stored = draft.appends?.[entityId]?.stored;
  const entity = draft.entities.find((candidate) => candidate.id === entityId);
  if (!stored || !entity) {
    return undefined;
  }
  const storedPropIds = new Set(propIds(stored.props));
  const storedReferenceIds = new Set(stored.references.map((reference) => reference.id));
  const storedRelationIds = new Set((draft.storedRelations ?? []).map((relation) => relation.id));
  return {
    addedIds: new Set([
      ...propIds(entity.props).filter((id) => !storedPropIds.has(id)),
      ...entity.references
        .filter((reference) => !storedReferenceIds.has(reference.id))
        .map((reference) => reference.id),
      ...draft.relations
        .filter(
          (relation) =>
            relation.entityIds.includes(entityId) && !storedRelationIds.has(relation.id)
        )
        .map((relation) => relation.id),
    ]),
    changedIds: new Set(storedRelationChanges(draft).updated.map(({ before }) => before.id)),
    addedLabels: new Set(entity.labels.filter((label) => !stored.labels.includes(label))),
    addedNotes: new Set(entity.notes.filter((note) => !stored.notes.includes(note))),
  };
};

/**
 * A link to an entity, told apart by its owner and by what holds it: the type
 * and value of its metaprop, the resource and value of its reference, or its
 * path in data. Every validation gives metaprops and references new ids, and
 * Detail reorders them, so neither ids nor paths last.
 */
interface EntityLink {
  ownerId: string;
  field: string;
  ids: string[];
}

type LinkHolder =
  | { kind: "prop"; prop: IProp; field: "type" | "value" }
  | { kind: "reference"; reference: IReference; field: "resource" | "value" }
  | { kind: "data" };

// the metaprop or reference a link path such as "props[0].value.entityId"
// points into
const linkHolder = (entity: IEntity, path: string): LinkHolder => {
  const prop = path.match(/^(props.*)\.(type|value)\.entityId$/);
  if (prop) {
    return {
      kind: "prop",
      prop: getAtPath(entity, prop[1]) as IProp,
      field: prop[2] as "type" | "value",
    };
  }
  const reference = path.match(/^(references\[\d+\])\.(resource|value)$/);
  if (reference) {
    return {
      kind: "reference",
      reference: getAtPath(entity, reference[1]) as IReference,
      field: reference[2] as "resource" | "value",
    };
  }
  return { kind: "data" };
};

const linkOf = (entity: IEntity, path: string): EntityLink => {
  const holder = linkHolder(entity, path);
  switch (holder.kind) {
    case "prop":
      return {
        ownerId: entity.id,
        field: `prop.${holder.field}`,
        ids: [holder.prop.type.entityId, holder.prop.value.entityId],
      };
    case "reference":
      return {
        ownerId: entity.id,
        field: `reference.${holder.field}`,
        ids: [holder.reference.resource, holder.reference.value],
      };
    default:
      return { ownerId: entity.id, field: path, ids: [] };
  }
};

// whether the database version of an appended draft holds the link
const storedHolds = (stored: IEntity, entity: IEntity, path: string, targetId: string) => {
  const holder = linkHolder(entity, path);
  switch (holder.kind) {
    case "prop":
      return findProp(stored.props ?? [], holder.prop.id)?.[holder.field].entityId === targetId;
    case "reference":
      return (
        (stored.references ?? []).find((reference) => reference.id === holder.reference.id)?.[
          holder.field
        ] === targetId
      );
    default:
      return getAtPath(stored, path) === targetId;
  }
};

/** What undoing one "append to it" needs, taken just before the append. */
export interface AppendUndo {
  entityId: string;
  storedId: string;
  // the draft as it was
  entity: IEntity;
  // the links to the stored entity the drafts held before the append, ids as
  // the append left them; they name the database entity, so they stay on it
  storedLinks: EntityLink[];
  // the relations that linked the stored entity before the append
  storedLinkRelationIds: string[];
  // its relations as they were
  relations: Relation.IRelation[];
  // the entities it points at; the append may leave out some of them
  entities: IEntity[];
  // which of those are Value copies
  copyIds: string[];
  // every draft then, to tell the drafts made since
  draftIds: string[];
  // the drafts made in the app then, which the entity limit skips
  createdIds: string[];
}

export const appendUndoOf = (
  draft: ImportDraft,
  entityId: string,
  storedId: string
): AppendUndo => {
  const ownerOf = (index: number) => draft.entities[index - 1];
  const refs = collectEntityRefs(
    draft.entities.map((entity, position) => ({ index: position + 1, entity, rawRelations: [] }))
  );
  const pointedAt = new Set(
    refs.filter((ref) => ownerOf(ref.entityIndex).id === entityId).map((ref) => ref.id)
  );
  const entities = draft.entities.filter((entity) => pointedAt.has(entity.id));
  const asAppended = (id: string) => (id === entityId ? storedId : id);
  return {
    entityId,
    storedId,
    entity: draft.entities.find((entity) => entity.id === entityId)!,
    storedLinks: refs
      .filter((ref) => ref.id === storedId)
      .map((ref) => {
        const link = linkOf(ownerOf(ref.entityIndex), ref.path);
        return { ...link, ids: link.ids.map(asAppended) };
      }),
    storedLinkRelationIds: draft.relations
      .filter((relation) => relation.entityIds.includes(storedId))
      .map((relation) => relation.id),
    relations: draft.relations.filter((relation) => relation.entityIds.includes(entityId)),
    entities,
    copyIds: entities.filter((entity) => isValueCopy(draft, entity.id)).map((entity) => entity.id),
    draftIds: draft.entities.map((entity) => entity.id),
    createdIds: draft.createdIds ?? [],
  };
};

/**
 * The undo of an append after another draft's id changed: a later "append to
 * it" gave that draft a stored id, or an undo gave it its own back, so undoing
 * this append leaves that draft as it is.
 */
export const replaceUndoEntityId = (
  undo: AppendUndo,
  fromId: string,
  toId: string
): AppendUndo => {
  const swap = (id: string) => (id === fromId ? toId : id);
  const replaced = replaceEntityId(
    { entities: [undo.entity, ...undo.entities], relations: undo.relations, existing: {} },
    fromId,
    toId
  );
  const [entity, ...entities] = replaced.entities;
  return {
    ...undo,
    entity,
    entities,
    relations: replaced.relations,
    storedLinks: undo.storedLinks.map((link) => ({
      ...link,
      ownerId: swap(link.ownerId),
      ids: link.ids.map(swap),
    })),
    copyIds: undo.copyIds.map(swap),
    draftIds: undo.draftIds.map(swap),
    createdIds: undo.createdIds.map(swap),
  };
};

/**
 * Undoes one "append to it". The draft and its relations of the import come
 * back as they were before the append, edits made in the Detail of another
 * draft included. The stored relations loaded for the append go, and so do
 * the drafts made since that only the appended one points at. The other
 * drafts keep every other change made since, the stored relations of other
 * appended drafts included; a link in them to the stored entity follows the
 * draft back, unless the database or the JSON put it there.
 */
export const undoAppend = (draft: ImportDraft, undo: AppendUndo): ImportDraft => {
  const { entityId, storedId } = undo;
  const swapBack = (id: string) => (id === storedId ? entityId : id);
  const present = new Set(draft.entities.map((entity) => entity.id));
  const appends = { ...draft.appends };
  delete appends[storedId];

  const heldBefore = [...undo.storedLinks];
  const keepsLink = (entity: IEntity, path: string) => {
    const stored = appends[entity.id]?.stored;
    if (stored && storedHolds(stored, entity, path, storedId)) {
      return true;
    }
    const link = linkOf(entity, path);
    const index = heldBefore.findIndex(
      (candidate) =>
        candidate.ownerId === link.ownerId &&
        candidate.field === link.field &&
        candidate.ids.join("|") === link.ids.join("|")
    );
    if (index === -1) {
      return false;
    }
    heldBefore.splice(index, 1);
    return true;
  };
  const relinked = (entity: IEntity): IEntity => {
    const paths = collectEntityRefs([{ index: 1, entity, rawRelations: [] }])
      .filter((ref) => ref.id === storedId && !keepsLink(entity, ref.path))
      .map((ref) => ref.path);
    if (!paths.length) {
      return entity;
    }
    const copy = structuredClone(entity);
    paths.forEach((path) => setAtPath(copy, path, entityId));
    return copy;
  };

  const entities = draft.entities.map((entity) =>
    entity.id === storedId ? undo.entity : relinked(entity)
  );
  // what the append left out as already stored comes back with the draft
  const restored = undo.entities.filter((entity) => !present.has(entity.id));

  // the stored relations of the stored entity, loaded for the append, go;
  // one that also links another appended draft stays, edits and all, as that
  // draft still shows it. Its stored and its edited copy decide together, so
  // both lists keep it or both drop it, and no edit reads as an unlink.
  const otherAppendIds = new Set(Object.keys(appends));
  const storedById = new Map(
    (draft.storedRelations ?? []).map((relation) => [relation.id, relation])
  );
  const currentById = new Map(draft.relations.map((relation) => [relation.id, relation]));
  const goes = (relationId: string) => {
    const copies = [storedById.get(relationId), currentById.get(relationId)].flatMap(
      (relation) => relation ?? []
    );
    return (
      copies.some((relation) => relation.entityIds.includes(storedId)) &&
      !copies.some((relation) => relation.entityIds.some((id) => otherAppendIds.has(id)))
    );
  };
  // a relation of the import the draft had comes back as it was; in any other,
  // a member that is the stored entity follows the draft back, unless the
  // database or the JSON put it there
  const originals = new Map(
    undo.relations
      .filter((relation) => !isStoredRelation(draft, relation.id))
      .map((relation) => [relation.id, relation])
  );
  const originalKeys = new Set([...originals.values()].map(relationKey));
  const jsonLinkIds = new Set(undo.storedLinkRelationIds);
  const relations = draft.relations
    .filter((relation) => !isStoredRelation(draft, relation.id) || !goes(relation.id))
    .flatMap((relation) => {
      const original = originals.get(relation.id);
      if (original) {
        return [original];
      }
      const stored = storedById.get(relation.id);
      const kept = stored ? stored.entityIds.includes(storedId) : jsonLinkIds.has(relation.id);
      const now =
        kept || !relation.entityIds.includes(storedId)
          ? relation
          : { ...relation, entityIds: relation.entityIds.map(swapBack) };
      // a copy of one the draft had, made since, gives way to it
      return !stored && originalKeys.has(relationKey(now)) ? [] : [now];
    });
  // one the validation dropped as stored, or one unlinked since, comes back too
  const keptIds = new Set(relations.map((relation) => relation.id));
  const nextRelations = [
    ...relations,
    ...[...originals.values()].filter((relation) => !keptIds.has(relation.id)),
  ];

  // a draft made since for the appended one only, such as a new entity picked
  // as its metaprop value, goes with the changes made to it; one that a kept
  // draft or a relation points at stays
  const refIds = (owners: IEntity[]) =>
    collectEntityRefs(
      owners.map((entity, position) => ({ index: position + 1, entity, rawRelations: [] }))
    ).map((ref) => ref.id);
  const all = [...entities, ...restored];
  const relationIds = new Set(nextRelations.flatMap((relation) => relation.entityIds));
  let dropped = new Set(
    refIds(draft.entities.filter((entity) => entity.id === storedId)).filter(
      (id) =>
        id !== storedId && present.has(id) && !undo.draftIds.includes(id) && !isValueCopy(draft, id)
    )
  );
  for (let changed = true; changed; ) {
    const used = new Set(refIds(all.filter((entity) => !dropped.has(entity.id))));
    const next = new Set([...dropped].filter((id) => !used.has(id) && !relationIds.has(id)));
    changed = next.size !== dropped.size;
    dropped = next;
  }

  // a draft made in the app that the append left out comes back as one
  const createdIds = [
    ...(draft.createdIds ?? []).map(swapBack),
    ...restored.filter((entity) => undo.createdIds.includes(entity.id)).map((entity) => entity.id),
  ].filter((id) => !dropped.has(id));

  // its own replace modes go with the append
  const { [storedId]: _undone, ...ownModes } = draft.replaceModes?.entities ?? {};
  return {
    ...draft,
    entities: all.filter((entity) => !dropped.has(entity.id)),
    relations: nextRelations,
    storedRelations: draft.storedRelations?.filter((relation) => !goes(relation.id)),
    appends,
    replaceModes: draft.replaceModes && { ...draft.replaceModes, entities: ownModes },
    valueCopyIds: [
      ...(draft.valueCopyIds ?? []),
      ...undo.copyIds.filter((id) => !present.has(id)),
    ],
    createdIds: createdIds.length || draft.createdIds ? createdIds : undefined,
    leftOutIds: draft.leftOutIds?.map(swapBack).filter((id) => !dropped.has(id)),
  };
};

/** Settles one conflict of an appended draft to the stored or the imported value. */
export const setConflictChoice = (
  draft: ImportDraft,
  entityId: string,
  conflictIndex: number,
  useImported: boolean
): ImportDraft => {
  const append = draft.appends?.[entityId];
  const conflict = append?.conflicts[conflictIndex];
  if (!append || !conflict) {
    return draft;
  }
  return {
    ...draft,
    entities: draft.entities.map((entity) =>
      entity.id === entityId ? applyConflictChoice(entity, conflict, useImported) : entity
    ),
    appends: {
      ...draft.appends,
      [entityId]: {
        ...append,
        conflicts: append.conflicts.map((candidate, index) =>
          index === conflictIndex ? { ...candidate, useImported } : candidate
        ),
      },
    },
  };
};

/** Settles one relation conflict of an appended draft to the stored or the imported relations. */
export const setRelationConflictChoice = (
  draft: ImportDraft,
  entityId: string,
  conflictIndex: number,
  useImported: boolean
): ImportDraft => {
  const append = draft.appends?.[entityId];
  if (!append?.relationConflicts?.[conflictIndex]) {
    return draft;
  }
  return {
    ...draft,
    appends: {
      ...draft.appends,
      [entityId]: {
        ...append,
        relationConflicts: append.relationConflicts.map((candidate, index) =>
          index === conflictIndex ? { ...candidate, useImported } : candidate
        ),
      },
    },
  };
};

/**
 * Settles every conflict of every appended draft to the stored or the
 * imported value; a conflict already settled that way is left as it is.
 */
export const setAllConflictChoices = (draft: ImportDraft, useImported: boolean): ImportDraft =>
  Object.entries(draft.appends ?? {}).reduce((current, [entityId, append]) => {
    const fieldsSettled = append.conflicts.reduce(
      (next, conflict, conflictIndex) =>
        conflict.useImported === useImported
          ? next
          : setConflictChoice(next, entityId, conflictIndex, useImported),
      current
    );
    return activeRelationConflicts(fieldsSettled, entityId).reduce(
      (next, { conflict, index }) =>
        conflict.useImported === useImported
          ? next
          : setRelationConflictChoice(next, entityId, index, useImported),
      fieldsSettled
    );
  }, draft);

const isValueCopy = (draft: ImportDraft, entityId: string) =>
  !!draft.valueCopyIds?.includes(entityId);

/** The drafts that have a tab: every one but the Value copies. */
export const tabEntities = (draft: ImportDraft): IEntity[] =>
  draft.entities.filter((entity) => !isValueCopy(draft, entity.id));

/**
 * Applies changes the way the server applies an entity update: nested objects
 * (data) merge, arrays and plain values are replaced.
 */
export const mergeChanges = <T extends object>(target: T, changes: Partial<T>): T => {
  const out = { ...target } as Record<string, unknown>;
  for (const [key, value] of Object.entries(changes)) {
    out[key] =
      isPlainObject(value) && isPlainObject(out[key])
        ? mergeChanges(out[key] as Record<string, unknown>, value)
        : value;
  }
  return out as T;
};

// the data of one class does not fit another, so a class change starts over
// from the defaults of the new class
const defaultDataFor = (entityClass: IEntity["class"]): object =>
  normalizeEntities([{ class: entityClass, labels: ["-"] }], {
    defaultLanguage: "" as IEntity["language"],
  }).entities[0].entity.data;

export const updateDraftEntity = (
  draft: ImportDraft,
  entityId: string,
  changes: Partial<IEntity>
): ImportDraft => ({
  ...draft,
  entities: draft.entities.map((entity) => {
    if (entity.id !== entityId) {
      return entity;
    }
    if (changes.class && changes.class !== entity.class) {
      return { ...mergeChanges(entity, changes), data: defaultDataFor(changes.class) };
    }
    return mergeChanges(entity, changes);
  }),
});

export const createDraftRelation = (
  draft: ImportDraft,
  relation: Relation.IRelation
): ImportDraft => ({ ...draft, relations: [...draft.relations, relation] });

export const updateDraftRelation = (
  draft: ImportDraft,
  relationId: string,
  changes: Partial<Relation.IRelation>
): ImportDraft => ({
  ...draft,
  relations: draft.relations.map((relation) =>
    relation.id === relationId ? mergeChanges(relation, changes) : relation
  ),
});

/**
 * Puts the given relations in the given order. A relation of the import has
 * no order value: the import creates them in list order and the server puts
 * each new one last, so Detail shows them after the stored ones in list
 * order, see buildDraftDetail.
 */
export const reorderDraftRelations = (draft: ImportDraft, orderedIds: string[]): ImportDraft => {
  const byId = new Map(draft.relations.map((relation) => [relation.id, relation]));
  const reordered = orderedIds.map((id) => byId.get(id)).filter(Boolean) as Relation.IRelation[];
  let next = 0;
  return {
    ...draft,
    // the moved relations take the slots they held before, in the new order
    relations: draft.relations.map((relation) =>
      orderedIds.includes(relation.id) ? reordered[next++] : relation
    ),
  };
};

/**
 * The order value that puts a moved stored relation between its stored
 * neighbours in `orderedIds`, or right after them when both hold the same
 * value. The server keeps an order value no sibling holds and puts a taken
 * one after its holder, and the import writes the moved relations one by
 * one, so the value avoids what any sibling holds as stored and as moved.
 * Undefined for a relation of the import, or one with no order value.
 */
const storedOrderAt = (
  draft: ImportDraft,
  orderedIds: string[],
  relationId: string
): number | undefined => {
  const orderOf = (id: string | undefined) =>
    draft.relations.find((relation) => relation.id === id)?.order;
  if (!isStoredRelation(draft, relationId) || typeof orderOf(relationId) !== "number") {
    return undefined;
  }
  const stored = orderedIds.filter(
    (id) => id === relationId || (isStoredRelation(draft, id) && typeof orderOf(id) === "number")
  );
  const at = stored.indexOf(relationId);
  const before = orderOf(stored[at - 1]);
  const after = orderOf(stored[at + 1]);
  const bound = before ?? after;
  if (bound === undefined) {
    return orderOf(relationId);
  }
  const taken = new Set(
    stored
      .filter((id) => id !== relationId)
      .flatMap((id) => [
        orderOf(id),
        draft.storedRelations?.find((relation) => relation.id === id)?.order,
      ])
  );
  if (before !== undefined && before === after) {
    // the server's place for a taken order: halfway to the next higher one,
    // or the next whole number
    const higher = [...taken].filter(
      (value): value is number => typeof value === "number" && value > before
    );
    return higher.length ? (before + Math.min(...higher)) / 2 : Math.floor(before) + 1;
  }
  let order =
    before === undefined ? bound - 1 : after === undefined ? bound + 1 : (before + after) / 2;
  while (taken.has(order)) {
    order = (order + bound) / 2;
  }
  return order;
};

export const deleteDraftRelation = (draft: ImportDraft, relationId: string): ImportDraft => ({
  ...draft,
  relations: draft.relations.filter((relation) => relation.id !== relationId),
});

/**
 * Removes every link to `removedId` from one draft: a metaprop typed by it
 * goes (with its children), a metaprop or reference value pointing at it is
 * cleared, a reference to it as resource goes, protocol entries go, and a
 * territory under it moves to `newParentId`.
 */
export const unlinkEntity = (
  entity: IEntity,
  removedId: string,
  newParentId: string | undefined
): { entity: IEntity; changes: string[] } => {
  let removedProps = 0;
  let clearedProps = 0;
  const cleanProps = (props: IProp[]): IProp[] =>
    props
      .filter((prop) => {
        if (prop.type.entityId === removedId) {
          removedProps++;
          return false;
        }
        return true;
      })
      .map((prop) => {
        const value =
          prop.value.entityId === removedId
            ? (clearedProps++, { ...prop.value, entityId: "" })
            : prop.value;
        return { ...prop, value, children: cleanProps(prop.children) };
      });
  const props = cleanProps(entity.props);

  let removedReferences = 0;
  let clearedReferences = 0;
  const references = entity.references
    .filter((reference) => {
      if (reference.resource === removedId) {
        removedReferences++;
        return false;
      }
      return true;
    })
    .map((reference) =>
      reference.value === removedId
        ? (clearedReferences++, { ...reference, value: "" })
        : reference
    );

  const changes: string[] = [];
  if (removedProps) changes.push(`${count(removedProps, "metaprop", "metaprops")} removed`);
  if (clearedProps) changes.push(`${count(clearedProps, "metaprop value", "metaprop values")} cleared`);
  if (removedReferences) changes.push(`${count(removedReferences, "reference", "references")} removed`);
  if (clearedReferences) changes.push(`${count(clearedReferences, "reference value", "reference values")} cleared`);

  let data = entity.data;
  if (entity.class === EntityEnums.Class.Territory) {
    const territoryData = (entity as ITerritory).data;
    const nextData = { ...territoryData };
    if (territoryData.parent && territoryData.parent.territoryId === removedId && newParentId) {
      nextData.parent = { ...territoryData.parent, territoryId: newParentId };
      changes.push("moved to the parent of the left-out territory");
    }
    if (territoryData.protocol) {
      const protocol = { ...territoryData.protocol } as unknown as Record<string, string | string[]>;
      let removedEntries = 0;
      for (const [key, value] of Object.entries(protocol)) {
        if (Array.isArray(value) && value.includes(removedId)) {
          protocol[key] = value.filter((id) => id !== removedId);
          removedEntries++;
        } else if (value === removedId) {
          protocol[key] = "";
          removedEntries++;
        }
      }
      if (removedEntries) {
        nextData.protocol = protocol as unknown as ITerritory["data"]["protocol"];
        changes.push(`${count(removedEntries, "protocol entry", "protocol entries")} removed`);
      }
    }
    data = nextData;
  }

  return { entity: changes.length ? { ...entity, props, references, data } : entity, changes };
};

const isAsymmetrical = (type: RelationEnums.Type) =>
  !!Relation.RelationRules[type]?.asymmetrical;

/** The relation's members plus, for a synonym, the stored groups it joins. */
const shownEntityIds = (draft: ImportDraft, relation: Relation.IRelation): string[] =>
  relation.type === RelationEnums.Type.Synonym
    ? unique([
        ...relation.entityIds,
        ...relation.entityIds.flatMap((id) => draft.storedSynonyms?.[id] ?? []),
      ])
    : relation.entityIds;

/** Database entities in draft synonyms whose stored group is not loaded yet. */
export const missingSynonymGroupIds = (draft: ImportDraft): string[] => {
  const draftIds = new Set(draft.entities.map((entity) => entity.id));
  return unique(
    draft.relations
      .filter((relation) => relation.type === RelationEnums.Type.Synonym)
      .flatMap((relation) => relation.entityIds)
      .filter((id) => !draftIds.has(id) && !(id in (draft.storedSynonyms ?? {})))
  );
};

/**
 * Applies new members to a draft synonym. The members Detail shows only from
 * stored groups are dropped, as the draft relation never holds them; a group
 * left with fewer than two members is removed, and so is a group of the import
 * left with no draft. A stored group keeps its other members, as stored Detail
 * keeps them when one entity leaves the group.
 */
const setSynonymMembers = (
  draft: ImportDraft,
  relationId: string,
  entityIds: string[]
): ImportDraft => {
  const relation = draft.relations.find((candidate) => candidate.id === relationId);
  if (!relation) {
    return draft;
  }
  const shownOnly = shownEntityIds(draft, relation).filter(
    (id) => !relation.entityIds.includes(id)
  );
  const members = entityIds.filter((id) => !shownOnly.includes(id));
  const hasDraft = members.some((id) => draft.entities.some((entity) => entity.id === id));
  return members.length < 2 || (!hasDraft && !isStoredRelation(draft, relationId))
    ? deleteDraftRelation(draft, relationId)
    : updateDraftRelation(draft, relationId, { entityIds: members });
};

/**
 * What the detail endpoint would answer for a draft, so Detail renders it as
 * it renders a stored entity: the entities it shows as tags, and its relations
 * split into its own (connections) and those pointing at it (iConnections).
 * Relations come as their first level; drafts have no usages or warnings.
 */
export const buildDraftDetail = (
  draft: ImportDraft,
  entityId: string,
  right: UserEnums.RoleMode
): IResponseDetail | undefined => {
  const entity = draft.entities.find((candidate) => candidate.id === entityId);
  if (!entity) {
    return undefined;
  }

  const storedIds = new Set((draft.storedRelations ?? []).map((relation) => relation.id));
  const orderOf = (relation: Relation.IRelation) => relation.order ?? EntityEnums.Order.Last;
  // as the server holds them after the import: the stored ones by order, as
  // stored Detail sorts them, then the import's, each created last in list order
  const inServerOrder = (list: Relation.IRelation[]) => [
    ...list
      .filter((relation) => storedIds.has(relation.id))
      .sort((a, b) => orderOf(a) - orderOf(b)),
    ...list.filter((relation) => !storedIds.has(relation.id)),
  ];

  // Detail shows the relations Import leaves, not those a conflict or replace
  // mode drops
  const dropped = droppedRelationIds(draft);
  const relations = {} as Relation.IUsedRelations;
  for (const type of RelationEnums.AllTypes) {
    const ofType = draft.relations.filter(
      (relation) => relation.type === type && !dropped.has(relation.id)
    );
    const own = ofType.filter((relation) => isOwnRelation(relation, entityId));
    (relations as Record<string, Relation.IDetailType<Relation.IRelation>>)[type] = {
      connections: (Relation.RelationRules[type]?.order ? inServerOrder(own) : own).map(
        (relation) => ({ ...relation, entityIds: shownEntityIds(draft, relation) })
      ),
      iConnections: isAsymmetrical(type)
        ? ofType.filter((relation) => relation.entityIds.slice(1).includes(entityId))
        : [],
    };
  }

  return {
    ...entity,
    right,
    entities: {
      ...draft.existing,
      ...Object.fromEntries(draft.entities.map((candidate) => [candidate.id, candidate])),
    },
    usedInStatements: [],
    usedInStatementProps: [],
    usedInMetaProps: [],
    usedInDocuments: [],
    usedInStatementIdentifications: [],
    usedInStatementClassifications: [],
    usedInReferences: [],
    usedInReferenceParts: [],
    usedAsTemplate: [],
    relations,
    warnings: [],
  };
};

/**
 * The drafts the import leaves out, each with the draft that is the reason:
 * a draft the user left out names itself; a draft that points at a left-out
 * new one through a metaprop, a reference or its parent territory can't be
 * created without it and names that one; and a Value of the input that only
 * left-out drafts point at names the first of them. A left-out appended draft
 * keeps the id of its stored entity, which stays in the database, so links to
 * it stay valid. A protocol entry naming a left-out draft is dropped instead,
 * see removedFromProtocols.
 */
export const leftOutDrafts = (draft: ImportDraft): Map<string, string> => {
  const leftOut = new Map((draft.leftOutIds ?? []).map((entityId) => [entityId, entityId]));
  if (!leftOut.size) {
    return leftOut;
  }
  const links = collectEntityRefs(
    draft.entities.map((entity, position) => ({ index: position + 1, entity, rawRelations: [] }))
  ).map((ref) => ({
    from: draft.entities[ref.entityIndex - 1].id,
    to: ref.id,
    inProtocol: ref.path.startsWith("data.protocol"),
  }));
  const values = new Set(
    tabEntities(draft)
      .filter((entity) => entity.class === EntityEnums.Class.Value)
      .map((entity) => entity.id)
  );
  // each round can leave out more, so it runs until a round adds nothing
  const appended = draft.appends ?? {};
  const cascading = links.filter((link) => !link.inProtocol && !(link.to in appended));
  let grew = true;
  while (grew) {
    grew = false;
    for (const { from, to } of cascading) {
      if (!leftOut.has(from) && leftOut.has(to)) {
        leftOut.set(from, to);
        grew = true;
      }
    }
    for (const valueId of values) {
      const users = links.filter((link) => link.to === valueId).map((link) => link.from);
      if (!leftOut.has(valueId) && users.length && users.every((user) => leftOut.has(user))) {
        leftOut.set(valueId, users[0]);
        grew = true;
      }
    }
  }
  return leftOut;
};

/**
 * Adds a draft made in the drafts, as a suggester's or the create modal's new
 * entity; it is created with the import like the drafts of the input.
 */
export const addDraftEntity = (draft: ImportDraft, entity: IEntity): ImportDraft => ({
  ...draft,
  entities: [...draft.entities, entity],
  createdIds: [...(draft.createdIds ?? []), entity.id],
});

/** Leaves the draft out of the import, or brings it back. */
export const toggleLeftOut = (draft: ImportDraft, entityId: string): ImportDraft => {
  const leftOutIds = draft.leftOutIds ?? [];
  return {
    ...draft,
    leftOutIds: leftOutIds.includes(entityId)
      ? leftOutIds.filter((id) => id !== entityId)
      : [...leftOutIds, entityId],
  };
};

// the ids of the drafts, once per draft; a draft is never changed in place
const draftIdCache = new WeakMap<ImportDraft, Set<string>>();
const draftIdsOf = (draft: ImportDraft): Set<string> => {
  let ids = draftIdCache.get(draft);
  if (!ids) {
    ids = new Set(draft.entities.map((entity) => entity.id));
    draftIdCache.set(draft, ids);
  }
  return ids;
};

/** The draft entity a relation is written under in the import JSON. */
const relationOwner = (
  draft: ImportDraft,
  relation: Relation.IRelation,
  leftOut: Map<string, string>
): string | undefined =>
  isAsymmetrical(relation.type)
    ? relation.entityIds[0]
    : relation.entityIds.find((id) => !leftOut.has(id) && draftIdsOf(draft).has(id));

// a left-out new draft is never created; a left-out appended draft keeps the
// id of its stored entity, which stays in the database
const isRemoved = (draft: ImportDraft, leftOut: Map<string, string>, entityId: string) =>
  leftOut.has(entityId) && !(entityId in (draft.appends ?? {}));

/**
 * The included territories whose protocol names the left-out draft. The
 * import drops those protocol entries and keeps the territories.
 */
export const removedFromProtocols = (draft: ImportDraft, entityId: string): string[] => {
  const leftOut = leftOutDrafts(draft);
  if (!isRemoved(draft, leftOut, entityId)) {
    return [];
  }
  const territories = draft.entities.filter(
    (entity) => entity.class === EntityEnums.Class.Territory && !leftOut.has(entity.id)
  );
  return unique(
    collectEntityRefs(
      territories.map((entity, position) => ({ index: position + 1, entity, rawRelations: [] }))
    )
      .filter((ref) => ref.id === entityId && ref.path.startsWith("data.protocol"))
      .map((ref) => territories[ref.entityIndex - 1].id)
  );
};

// the entities draftToImportJson lists, in its order, their protocols without
// the left-out new drafts
const importJsonEntities = (draft: ImportDraft): IEntity[] => {
  const leftOut = leftOutDrafts(draft);
  const removedIds = [...leftOut.keys()].filter((id) => isRemoved(draft, leftOut, id));
  const withoutRemoved = (entity: IEntity): IEntity =>
    entity.class === EntityEnums.Class.Territory
      ? removedIds.reduce((current, id) => unlinkEntity(current, id, undefined).entity, entity)
      : entity;
  const included = tabEntities(draft)
    .filter((entity) => !leftOut.has(entity.id))
    .map(withoutRemoved);
  // a Value copy no draft points at any more is not created
  const pointedAt = new Set(
    collectEntityRefs(
      included.map((entity, position) => ({ index: position + 1, entity, rawRelations: [] }))
    ).map((ref) => ref.id)
  );
  return draft.entities
    .filter((entity) =>
      isValueCopy(draft, entity.id) ? pointedAt.has(entity.id) : !leftOut.has(entity.id)
    )
    .map(withoutRemoved);
};

/**
 * The relation as the import JSON carries it, or undefined when the JSON
 * leaves it out. A left-out new draft is never created: a synonym cloud drops
 * it as a member, any other relation goes with it. A left-out appended draft
 * stays a member, but a relation written under it goes.
 */
const sentRelation = (
  draft: ImportDraft,
  leftOut: Map<string, string>,
  relation: Relation.IRelation
): Relation.IRelation | undefined => {
  // a stored relation is written as a change to it, not as a new one; an
  // imported one the user didn't pick over stored ones is not written
  if (isStoredRelation(draft, relation.id) || droppedRelationIds(draft).has(relation.id)) {
    return undefined;
  }
  // a cloud loses its removed members; one that loses none is sent as it is,
  // which tells draftAfterAppend that the validation saw it unchanged
  const kept = relation.entityIds.filter((id) => !isRemoved(draft, leftOut, id));
  const sent =
    Relation.RelationRules[relation.type]?.cloudType && kept.length < relation.entityIds.length
      ? { ...relation, entityIds: kept }
      : relation;
  const owner = relationOwner(draft, sent, leftOut);
  return sent.entityIds.length >= 2 &&
    sent.entityIds.every((id) => !isRemoved(draft, leftOut, id)) &&
    owner &&
    !leftOut.has(owner)
    ? sent
    : undefined;
};

const importJsonRelations = (
  draft: ImportDraft,
  leftOut: Map<string, string>
): Relation.IRelation[] =>
  draft.relations.flatMap((relation) => sentRelation(draft, leftOut, relation) ?? []);

/**
 * The issues of a validation of draftToImportJson(draft), each with the id of
 * the draft it is about; the ids stay right when tabs close afterwards.
 */
export const issuesWithEntityIds = (draft: ImportDraft, issues: ImportIssue[]): ImportIssue[] => {
  const entities = importJsonEntities(draft);
  return issues.map((issue) =>
    issue.entityIndex ? { ...issue, entityId: entities[issue.entityIndex - 1]?.id } : issue
  );
};

/**
 * The drafts in the import format, each relation listed once under the entity
 * it belongs to, so the edited drafts pass through the same validation as
 * pasted JSON. The drafts left out are not in it.
 */
export const draftToImportJson = (draft: ImportDraft): object[] => {
  const leftOut = leftOutDrafts(draft);
  const relationsByOwner = new Map<string, Relation.IRelation[]>();
  for (const relation of importJsonRelations(draft, leftOut)) {
    const owner = relationOwner(draft, relation, leftOut);
    if (owner) {
      relationsByOwner.set(owner, [...(relationsByOwner.get(owner) ?? []), relation]);
    }
  }
  return importJsonEntities(draft).map((entity) => ({
    ...buildEntityJson(entity, undefined),
    relations: (relationsByOwner.get(entity.id) ?? []).map((relation) => ({
        type: relation.type,
        entityIds: relation.entityIds,
        ...(relation.type === RelationEnums.Type.Identification
          ? { certainty: (relation as Relation.IIdentification).certainty }
          : {}),
      })),
  }));
};

/** Entities the drafts refer to that are neither drafts nor loaded yet. */
export const missingEntityIds = (draft: ImportDraft): string[] => {
  const known = new Set([
    ...Object.keys(draft.existing),
    ...draft.entities.map((entity) => entity.id),
  ]);
  const refs = collectEntityRefs(
    draft.entities.map((entity, position) => ({ index: position + 1, entity, rawRelations: [] }))
  ).map((ref) => ref.id);
  const relationIds = draft.relations.flatMap((relation) => shownEntityIds(draft, relation));
  return unique([...refs, ...relationIds]).filter((id) => !known.has(id));
};

/**
 * Detail's writes for the drafts: each one changes the draft through
 * `change`, and nothing reaches the database.
 */
export const createDraftWrites = (
  change: (update: (draft: ImportDraft) => ImportDraft) => void
): EntityWrites => {
  const settle = (update: (draft: ImportDraft) => ImportDraft) => {
    change(update);
    return Promise.resolve(LOCAL_WRITE_RESPONSE);
  };

  return {
    updateEntity: (entity, changes) =>
      settle((draft) => updateDraftEntity(draft, entity.id, changes)),
    createRelation: (relation) => settle((draft) => createDraftRelation(draft, relation)),
    updateRelation: (relationId, changes) =>
      settle((draft) => {
        const relation = draft.relations.find((candidate) => candidate.id === relationId);
        return relation?.type === RelationEnums.Type.Synonym && changes.entityIds
          ? setSynonymMembers(draft, relationId, changes.entityIds)
          : updateDraftRelation(draft, relationId, changes);
      }),
    deleteRelation: (relationId) => settle((draft) => deleteDraftRelation(draft, relationId)),
    moveRelation: (siblings, relationId, index) => {
      const ids = siblings.map((relation) => relation.id).filter((id) => id !== relationId);
      ids.splice(index, 0, relationId);
      return settle((draft) => {
        const reordered = reorderDraftRelations(draft, ids);
        const order = storedOrderAt(reordered, ids, relationId);
        return order === undefined
          ? reordered
          : updateDraftRelation(reordered, relationId, { order });
      });
    },
    // a draft joins its own group; groups of stored entities are merged by
    // the server when the import creates the relation
    joinSynonymGroup: (entity, memberId, ownGroup) =>
      ownGroup
        ? settle((draft) =>
            setSynonymMembers(draft, ownGroup.id, [...ownGroup.entityIds, memberId])
          )
        : settle((draft) =>
            createDraftRelation(draft, {
              id: uuidv4(),
              entityIds: [entity.id, memberId],
              type: RelationEnums.Type.Synonym,
            })
          ),
  };
};
