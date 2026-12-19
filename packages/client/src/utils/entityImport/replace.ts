import { RelationEnums } from "@inkvisitor/shared/enums";
import { IEntity, IProp, Relation } from "@inkvisitor/shared/types";
import { isDuplicateLabel } from "utils/entityLabels";
import {
  AppendInfo,
  FIELD_CATEGORIES,
  findProp,
  SameEntity,
  sameEntityBy,
  sameProp,
  sameReference,
  sameText,
  StoredItems,
} from "./appendMerge";
import type { ImportDraft } from "./draft";
import { isOwnRelation, relationKey } from "./relations";

/** The lists of an appended entity that the import can replace instead of adding to them. */
export const REPLACE_CATEGORIES = ["relations", ...FIELD_CATEGORIES] as const;

export type ReplaceCategory = (typeof REPLACE_CATEGORIES)[number];

/**
 * Which lists the appends replace instead of adding to. A choice made for one
 * appended entity overrides the batch.
 */
export interface ReplaceModes {
  batch: ReplaceCategory[];
  // by appended entity id: true replaces, false appends
  entities?: Record<string, Partial<Record<ReplaceCategory, boolean>>>;
}

/** Whether the list replaces, for one appended entity or, given no id, for the batch. */
export const replacesFor = (
  draft: Pick<ImportDraft, "replaceModes">,
  entityId: string | undefined,
  category: ReplaceCategory
): boolean =>
  (entityId === undefined ? undefined : draft.replaceModes?.entities?.[entityId]?.[category]) ??
  !!draft.replaceModes?.batch.includes(category);

/** The lists one appended entity sets apart from the batch. */
export const ownReplaceCategories = (
  draft: Pick<ImportDraft, "replaceModes">,
  entityId: string
): ReplaceCategory[] =>
  Object.keys(draft.replaceModes?.entities?.[entityId] ?? {}) as ReplaceCategory[];

const NOTHING: StoredItems = { props: [], references: [], labels: [], notes: [] };

/**
 * The stored metaprops of a type the input gives on the same level, except
 * those the input gives itself (same type and value). A stored metaprop the
 * input gives stays, and its children are compared with the children the
 * input gives it.
 */
const replaceableProps = (stored: IProp[], input: IProp[], same: SameEntity): string[] =>
  stored.flatMap((prop) => {
    const given = input.filter((candidate) => sameProp(prop, candidate, same));
    if (given.length) {
      return replaceableProps(
        prop.children,
        given.flatMap((candidate) => candidate.children),
        same
      );
    }
    return input.some((candidate) => same(prop.type.entityId, candidate.type.entityId))
      ? [prop.id]
      : [];
  });

/**
 * The stored items replace mode drops from an appended entity: the metaprops
 * and references that share a type or a resource with an item of the input,
 * except those the input gives itself; the alternative labels and the notes
 * as a whole, unless the input gives none. The main label stays, as its
 * conflict settles it.
 */
const replaceableOf = (append: AppendInfo, same: SameEntity): StoredItems => {
  const { stored, input } = append;
  if (!input) {
    return NOTHING;
  }
  return {
    props: replaceableProps(stored.props, input.props, same),
    references: stored.references
      .filter(
        (reference) =>
          input.references.some((candidate) => same(reference.resource, candidate.resource)) &&
          !input.references.some((candidate) => sameReference(reference, candidate, same))
      )
      .map((reference) => reference.id),
    labels:
      input.labels.length > 1
        ? stored.labels.slice(1).filter((label) => !isDuplicateLabel(input.labels, label))
        : [],
    notes: input.notes.length
      ? stored.notes.filter((note) => !input.notes.some((candidate) => sameText(note, candidate)))
      : [],
  };
};

const sameId = <T extends { id: string }>(a: T, b: T) => a.id === b.id;
const sameString = (a: string, b: string) => a === b;

const withoutProps = (props: IProp[], ids: Set<string>): IProp[] =>
  props
    .filter((prop) => !ids.has(prop.id))
    .map((prop) => ({ ...prop, children: withoutProps(prop.children, ids) }));

/**
 * `list` with the `items` of `stored` back in it, in their stored order: each
 * after the stored item before it that the list holds, else before the next
 * one the list holds, else at `first`.
 */
const putBack = <T>(
  list: T[],
  stored: T[],
  items: T[],
  isSame: (a: T, b: T) => boolean,
  first = 0
): T[] => {
  const out = [...list];
  const indexOf = (item: T) => out.findIndex((candidate) => isSame(candidate, item));
  stored.forEach((item, at) => {
    if (!items.some((other) => isSame(other, item)) || indexOf(item) !== -1) {
      return;
    }
    const before = stored
      .slice(0, at)
      .reverse()
      .find((other) => indexOf(other) !== -1);
    const after = stored.slice(at + 1).find((other) => indexOf(other) !== -1);
    const index =
      before !== undefined ? indexOf(before) + 1 : after !== undefined ? indexOf(after) : first;
    out.splice(Math.max(index, first), 0, item);
  });
  return out;
};

// each stored metaprop goes back under its stored parent, while the draft holds it
const putBackProps = (props: IProp[], stored: IProp[], ids: Set<string>): IProp[] =>
  putBack(
    props,
    stored,
    stored.filter((prop) => ids.has(prop.id)),
    sameId
  ).map((prop) => {
    const storedProp = stored.find((candidate) => candidate.id === prop.id);
    return storedProp
      ? { ...prop, children: putBackProps(prop.children, storedProp.children, ids) }
      : prop;
  });

/** How replace mode takes the stored items of one list out of a draft and puts them back. */
const FIELD_LISTS: Record<
  keyof StoredItems,
  {
    holds: (entity: IEntity, item: string) => boolean;
    drop: (entity: IEntity, items: Set<string>) => IEntity;
    putBack: (entity: IEntity, stored: IEntity, items: string[]) => IEntity;
  }
> = {
  props: {
    holds: (entity, item) => !!findProp(entity.props, item),
    drop: (entity, items) => ({ ...entity, props: withoutProps(entity.props, items) }),
    putBack: (entity, stored, items) => ({
      ...entity,
      props: putBackProps(entity.props, stored.props, new Set(items)),
    }),
  },
  references: {
    holds: (entity, item) => entity.references.some((reference) => reference.id === item),
    drop: (entity, items) => ({
      ...entity,
      references: entity.references.filter((reference) => !items.has(reference.id)),
    }),
    putBack: (entity, stored, items) => ({
      ...entity,
      references: putBack(
        entity.references,
        stored.references,
        stored.references.filter((reference) => items.includes(reference.id)),
        sameId
      ),
    }),
  },
  // the main label never leaves its place
  labels: {
    holds: (entity, item) => entity.labels.slice(1).includes(item),
    drop: (entity, items) => ({
      ...entity,
      labels: entity.labels.filter((label, index) => index === 0 || !items.has(label)),
    }),
    putBack: (entity, stored, items) => ({
      ...entity,
      labels: putBack(entity.labels, stored.labels, items, sameString, 1),
    }),
  },
  notes: {
    holds: (entity, item) => entity.notes.includes(item),
    drop: (entity, items) => ({
      ...entity,
      notes: entity.notes.filter((note) => !items.has(note)),
    }),
    putBack: (entity, stored, items) => ({
      ...entity,
      notes: putBack(entity.notes, stored.notes, items, sameString),
    }),
  },
};

/**
 * The appended draft with the stored items replace mode took out back in it,
 * from the stored entity it was merged with.
 */
export const withReplacedFields = (entity: IEntity, append: AppendInfo): IEntity =>
  FIELD_CATEGORIES.reduce((next, category) => {
    const items = append.replaced?.[category] ?? [];
    return items.length ? FIELD_LISTS[category].putBack(next, append.stored, items) : next;
  }, entity);

// the stored items replace mode took out of the draft that it holds, or no longer holds
const replacedItems = (entity: IEntity, append: AppendInfo, held: boolean): StoredItems =>
  Object.fromEntries(
    FIELD_CATEGORIES.map((category) => [
      category,
      (append.replaced?.[category] ?? []).filter(
        (item) => FIELD_LISTS[category].holds(entity, item) === held
      ),
    ])
  ) as StoredItems;

/** The stored items replace mode took out of the draft that Detail added again. */
export const readdedItems = (entity: IEntity, append: AppendInfo): StoredItems =>
  replacedItems(entity, append, true);

/** The stored items replace mode drops from the draft: taken out, not added again. */
export const droppedItems = (entity: IEntity, append: AppendInfo): StoredItems =>
  replacedItems(entity, append, false);

/**
 * Takes out of each appended draft the stored items its replace modes drop,
 * so Detail shows the draft as Import writes it, and puts back those a list
 * set to append again had taken out. An item taken out once and added again
 * in Detail stays.
 */
export const syncReplacedFields = (draft: ImportDraft): ImportDraft => {
  const appends = draft.appends;
  if (!appends) {
    return draft;
  }
  const byId = new Map<string, IEntity>([
    ...Object.entries(draft.existing),
    ...draft.entities.map((entity): [string, IEntity] => [entity.id, entity]),
  ]);
  const same = sameEntityBy((entityId) => byId.get(entityId));
  let nextAppends = appends;
  const entities = draft.entities.map((entity) => {
    const append = appends[entity.id];
    if (!append) {
      return entity;
    }
    const replaced: StoredItems = { ...NOTHING, ...append.replaced };
    const replaceable = FIELD_CATEGORIES.some((category) => replacesFor(draft, entity.id, category))
      ? replaceableOf(append, same)
      : NOTHING;
    let next = entity;
    let changed = false;
    for (const category of FIELD_CATEGORIES) {
      const list = FIELD_LISTS[category];
      if (replacesFor(draft, entity.id, category)) {
        const dropped = replaceable[category].filter(
          (item) => !replaced[category].includes(item) && list.holds(next, item)
        );
        if (dropped.length) {
          next = list.drop(next, new Set(dropped));
          replaced[category] = [...replaced[category], ...dropped];
          changed = true;
        }
      } else if (replaced[category].length) {
        next = list.putBack(next, append.stored, replaced[category]);
        replaced[category] = [];
        changed = true;
      }
    }
    if (changed) {
      nextAppends = { ...nextAppends, [entity.id]: { ...append, replaced } };
    }
    return next;
  });
  return nextAppends === appends ? draft : { ...draft, entities, appends: nextAppends };
};

/**
 * Sets a list to replace or to append, for the batch or, given an appended
 * entity's id, for that entity. A choice for an entity that matches the batch
 * clears the entity's own, so the entity follows the batch again.
 */
export const setReplaceMode = (
  draft: ImportDraft,
  category: ReplaceCategory,
  replace: boolean,
  entityId?: string
): ImportDraft => {
  const modes = draft.replaceModes ?? { batch: [] };
  const batch = modes.batch.filter((other) => other !== category);
  if (entityId === undefined) {
    return syncReplacedFields({
      ...draft,
      replaceModes: { ...modes, batch: replace ? [...batch, category] : batch },
    });
  }
  const { [category]: _previous, ...own } = modes.entities?.[entityId] ?? {};
  const { [entityId]: _entity, ...others } = modes.entities ?? {};
  const kept = replace === modes.batch.includes(category) ? own : { ...own, [category]: replace };
  return syncReplacedFields({
    ...draft,
    replaceModes: {
      ...modes,
      entities: Object.keys(kept).length ? { ...others, [entityId]: kept } : others,
    },
  });
};

/** Whether any of these appended entities replaces a list. */
export const replacesAny = (draft: ImportDraft, entityIds: string[]): boolean =>
  entityIds.some((entityId) =>
    REPLACE_CATEGORIES.some((category) => replacesFor(draft, entityId, category))
  );

/**
 * The stored relations replace mode unlinks, each with the appended draft
 * whose mode unlinks it: the draft's own stored relations of a type the
 * drafts give it new relations of, except those the input gives again.
 * Synonyms always append, as the server merges their groups. `dropped` are
 * the relations the relation conflicts leave out; their types count for
 * nothing.
 */
export const replacedRelations = (
  draft: ImportDraft,
  dropped: Set<string>
): Map<string, string> => {
  const unlinks = new Map<string, string>();
  const replacing = Object.entries(draft.appends ?? {}).filter(([entityId]) =>
    replacesFor(draft, entityId, "relations")
  );
  if (!replacing.length) {
    return unlinks;
  }
  const storedIds = new Set((draft.storedRelations ?? []).map((relation) => relation.id));
  // the own relations of each replacing draft, in one pass over the relations
  const ownBy = new Map(replacing.map(([entityId]) => [entityId, [] as Relation.IRelation[]]));
  for (const relation of draft.relations) {
    if (relation.type !== RelationEnums.Type.Synonym && !dropped.has(relation.id)) {
      new Set(relation.entityIds).forEach((entityId) => {
        if (isOwnRelation(relation, entityId)) {
          ownBy.get(entityId)?.push(relation);
        }
      });
    }
  }
  for (const [entityId, append] of replacing) {
    const own = ownBy.get(entityId)!;
    const held = new Set(append.heldRelationKeys);
    const types = new Set<string>([
      ...own.filter((relation) => !storedIds.has(relation.id)).map((relation) => relation.type),
      ...[...held].map((key) => key.slice(0, key.indexOf(":"))),
    ]);
    own
      .filter(
        (relation) =>
          storedIds.has(relation.id) &&
          types.has(relation.type) &&
          !held.has(relationKey(relation)) &&
          !unlinks.has(relation.id)
      )
      .forEach((relation) => unlinks.set(relation.id, entityId));
  }
  return unlinks;
};
