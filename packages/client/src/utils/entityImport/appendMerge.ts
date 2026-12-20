import { EntityEnums } from "@inkvisitor/shared/enums";
import { IEntity, IProp, IReference, Relation } from "@inkvisitor/shared/types";
import { isDuplicateLabel } from "utils/entityLabels";
import { count, getAtPath, isPlainObject, parentTerritoryId, sameJson, setAtPath } from "./helpers";
import type { ReplaceCategory } from "./replace";

/**
 * A field that holds one value, set differently in the database and in the
 * import. The draft holds the stored value until the user picks the imported
 * one.
 */
export interface AppendConflict {
  // "detail", "language", "legacyId", "labels[0]" or a data path like "data.pos"
  path: string;
  label: string;
  // the two values as shown
  stored: string;
  imported: string;
  // the two values as held, written back with their own type
  storedValue: unknown;
  importedValue: unknown;
  useImported: boolean;
}

/** What the import holds that the stored entity already has. */
export interface AppendSkips {
  labels: number;
  notes: number;
  fields: number;
  props: number;
  references: number;
  relations: number;
  // Values of the input left uncreated, as only skipped metaprops or
  // references used them
  values: number;
}

/**
 * A relation of the import that takes the place of stored ones: a type that
 * allows one relation per entity, or an Identification with another
 * certainty. Import sends the imported relation and unlinks the stored ones
 * only when the user picks the import; until then the stored ones stay and
 * the imported one is not sent. Both stay in the drafts' relations.
 */
export interface RelationConflict {
  importedId: string;
  stored: Relation.IRelation[];
  useImported: boolean;
}

/** The lists of an appended entity replace mode takes stored items out of. */
export const FIELD_CATEGORIES = ["props", "references", "labels", "notes"] as const;

/** Stored items of an appended entity: metaprops and references by id, labels and notes by text. */
export type StoredItems = Record<(typeof FIELD_CATEGORIES)[number], string[]>;

/** An input entity whose id is taken: it is appended to the stored entity. */
export interface AppendInfo {
  // the entity as the database held it when the import was validated
  stored: IEntity;
  conflicts: AppendConflict[];
  relationConflicts?: RelationConflict[];
  skipped: AppendSkips;
  // no label of the input matches a stored one: its id may point at another
  // entity than the one the input means
  labelMismatch?: boolean;
  // the input's own lists, as merged, for replace mode to compare the stored
  // ones with; an item the stored entity holds has the stored ids
  input?: Pick<IEntity, (typeof FIELD_CATEGORIES)[number]>;
  // the lists the input leaves out, which replace keeps as stored
  omittedLists?: ReplaceCategory[];
  // the stored relations the input gives again, by relationKey
  heldRelationKeys?: string[];
  // tree relations of the import that stored relations of the entity imply;
  // the drafts skip one while any of those stays
  impliedRelations?: { relationId: string; via: Relation.IRelation[] }[];
  // the stored items replace mode took out of the draft
  replaced?: Partial<StoredItems>;
}

// case, accents and spacing don't tell two labels apart here
const looseLabel = (label: string) =>
  label
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Whether none of the imported labels matches a stored one. */
export const labelsDiffer = (stored: string[], imported: string[]): boolean => {
  const known = new Set(stored.map(looseLabel));
  return !imported.some((label) => known.has(looseLabel(label)));
};

export const emptySkips = (): AppendSkips => ({
  labels: 0,
  notes: 0,
  fields: 0,
  props: 0,
  references: 0,
  relations: 0,
  values: 0,
});

// Detail lets the user edit these; a resource keeps its document. The status
// always stays as stored.
const SCALAR_FIELDS = ["detail", "language", "legacyId"] as const;

/**
 * The fields the input set itself. A language it leaves out is filled with
 * the user's language and a logical type with definite; neither must compete
 * with the stored value.
 */
export interface GivenFields {
  language?: boolean;
  logicalType?: boolean;
  // the input's metaprops as written, which tell the modifiers they set
  props?: unknown;
}

// The modifiers of a metaprop and of its type and value. A metaprop that
// matches a stored one compares only those the input sets, as the rest hold
// defaults.
const PROP_MODIFIERS = [
  "elvl",
  "certainty",
  "logic",
  "mood",
  "moodvariant",
  "bundleOperator",
  "bundleStart",
  "bundleEnd",
];
const SPEC_MODIFIERS = ["elvl", "logic", "virtuality", "partitivity"];

/** The modifier paths an input metaprop sets, such as "certainty" or "type.elvl". */
const givenModifiers = (raw: unknown): string[] => {
  if (!isPlainObject(raw)) {
    return [];
  }
  const specPaths = (side: "type" | "value") => {
    const spec = raw[side];
    return isPlainObject(spec)
      ? SPEC_MODIFIERS.filter((key) => spec[key] !== undefined).map((key) => `${side}.${key}`)
      : [];
  };
  return [
    ...PROP_MODIFIERS.filter((key) => raw[key] !== undefined),
    ...specPaths("type"),
    ...specPaths("value"),
  ];
};

// A conflict on the modifiers of a stored metaprop names it by id, as Detail
// may move or delete metaprops: "props#<id>". Its two values hold the
// modifiers that differ, by path: { certainty: "1", "type.elvl": "2" }.
const PROP_CONFLICT = /^props#(.+)$/;

/** The id of the metaprop a conflict is about; undefined for a conflict on another field. */
export const propConflictId = (path: string): string | undefined => path.match(PROP_CONFLICT)?.[1];

/** A metaprop's values at modifier paths such as "certainty" or "type.elvl", by path. */
export const modifierValues = (prop: IProp, modifiers: string[]): Record<string, unknown> =>
  Object.fromEntries(modifiers.map((modifier) => [modifier, getAtPath(prop, modifier)]));

/** Every metaprop of the list, its children after it. */
export const allProps = (props: IProp[]): IProp[] =>
  props.flatMap((prop) => [prop, ...allProps(prop.children)]);

export const findProp = (props: IProp[], propId: string): IProp | undefined => {
  for (const prop of props) {
    const found = prop.id === propId ? prop : findProp(prop.children, propId);
    if (found) {
      return found;
    }
  }
  return undefined;
};

const updateProp = (props: IProp[], propId: string, update: (prop: IProp) => IProp): IProp[] =>
  props.map((prop) =>
    prop.id === propId
      ? update(prop)
      : { ...prop, children: updateProp(prop.children, propId, update) }
  );
// mergeIntoStored and appendChanges compare a territory's parent by its id alone
export const SKIPPED_DATA_KEYS = ["parent", "validations", "documentId"];

/** The conflict on a territory's parent holds the two parent ids. */
export const PARENT_PATH = "data.parent.territoryId";

const FIELD_LABELS: Record<string, string> = {
  "labels[0]": "main label",
  language: "label language",
  status: "status",
  legacyId: "legacy id",
  [PARENT_PATH]: "parent territory",
  "data.pos": "part of speech",
  "data.logicalType": "logical type",
  "data.url": "URL",
  "data.partValueLabel": "part value label",
  "data.partValueBaseURL": "part value base URL",
};

const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0);

/**
 * Whether two entity ids name the same thing. A Value only holds its text, so
 * two Values with the same label count as the same, whatever their ids.
 */
export type SameEntity = (storedId: string, importedId: string) => boolean;

export const sameEntityBy =
  (entityOf: (entityId: string) => IEntity | undefined): SameEntity =>
  (storedId, importedId) => {
    if (storedId === importedId) {
      return true;
    }
    const stored = entityOf(storedId);
    const imported = entityOf(importedId);
    return (
      stored?.class === EntityEnums.Class.Value &&
      imported?.class === EntityEnums.Class.Value &&
      stored.labels[0] === imported.labels[0]
    );
  };

// labels and notes compare trimmed, because surrounding whitespace is
// invisible in Detail
export const sameText = (stored: string, imported: string) => stored.trim() === imported.trim();

export const sameReference = (stored: IReference, imported: IReference, same: SameEntity) =>
  same(stored.resource, imported.resource) && same(stored.value, imported.value);

export const sameProp = (stored: IProp, imported: IProp, same: SameEntity) =>
  same(stored.type.entityId, imported.type.entityId) &&
  same(stored.value.entityId, imported.value.entityId);

/**
 * The imported metaprops and references, each one a stored item matches
 * written with the ids of that stored item; metaprop children compare with the
 * children of their match. Import creates no Value the input names for a
 * stored item, so later only the stored ids still find it.
 */
export const withStoredIds = (
  stored: Pick<IEntity, "props" | "references">,
  imported: Pick<IEntity, "props" | "references">,
  same: SameEntity
): Pick<IEntity, "props" | "references"> => {
  const propsOf = (storedProps: IProp[], importedProps: IProp[]): IProp[] =>
    importedProps.map((prop) => {
      const match = storedProps.find((candidate) => sameProp(candidate, prop, same));
      return match
        ? {
            ...prop,
            type: { ...prop.type, entityId: match.type.entityId },
            value: { ...prop.value, entityId: match.value.entityId },
            children: propsOf(match.children, prop.children),
          }
        : prop;
    });
  return {
    props: propsOf(stored.props, imported.props),
    references: imported.references.map((reference) => {
      const match = stored.references.find((candidate) =>
        sameReference(candidate, reference, same)
      );
      return match ? { ...reference, resource: match.resource, value: match.value } : reference;
    }),
  };
};

/**
 * The stored metaprops plus the imported ones they lack. An imported metaprop
 * with the type and value of a stored one is that metaprop: it is skipped and
 * its children are merged into the stored children, so a subproperty can be
 * added to a stored property.
 */
const mergeProps = (
  stored: IProp[],
  imported: IProp[],
  same: SameEntity,
  skips: AppendSkips,
  conflicts: AppendConflict[],
  // the input's metaprops as written, in the order of `imported`
  raw: unknown
): IProp[] => {
  const merged = [...stored];
  imported.forEach((prop, propIndex) => {
    const matchIndex = merged.findIndex((candidate) => sameProp(candidate, prop, same));
    if (matchIndex === -1) {
      merged.push(prop);
      return;
    }
    skips.props++;
    const match = merged[matchIndex];
    const rawProp = Array.isArray(raw) ? raw[propIndex] : undefined;
    const differing = givenModifiers(rawProp).filter(
      (modifier) => !sameJson(getAtPath(match, modifier), getAtPath(prop, modifier))
    );
    if (differing.length) {
      conflicts.push({
        ...conflictOf(
          `props#${match.id}`,
          modifierValues(match, differing),
          modifierValues(prop, differing)
        ),
        label: "metaprop",
      });
    }
    merged[matchIndex] = {
      ...match,
      children: mergeProps(
        match.children,
        prop.children,
        same,
        skips,
        conflicts,
        isPlainObject(rawProp) ? rawProp.children : undefined
      ),
    };
  });
  return merged;
};

/**
 * A metaprop or reference the append adds beside a stored one with the same
 * type or resource and another value. It may be a second value or a
 * replacement the import can't make, so the user is told.
 */
export interface AppendPairWarning {
  kind: "prop" | "reference";
  // the metaprop type or the resource
  keyId: string;
  storedValueIds: string[];
  addedValueId: string;
  // the types of the stored metaprops it sits under, outermost first
  parentTypeIds: string[];
}

/**
 * The pair warnings of an appended draft as it is now, edits in Detail
 * included. Metaprops are compared only with the stored metaprops on the same
 * level: the top level, or the children of one stored metaprop.
 */
export const pairWarnings = (
  stored: IEntity,
  entity: IEntity,
  same: SameEntity
): AppendPairWarning[] => {
  const warnings: AppendPairWarning[] = [];

  const compareProps = (storedProps: IProp[], props: IProp[], parentTypeIds: string[]) => {
    const storedIds = new Set(storedProps.map((prop) => prop.id));
    for (const prop of props) {
      const storedProp = storedProps.find((candidate) => candidate.id === prop.id);
      if (storedProp) {
        compareProps(storedProp.children, prop.children, [
          ...parentTypeIds,
          storedProp.type.entityId,
        ]);
        continue;
      }
      const storedValueIds = props
        .filter(
          (candidate) =>
            storedIds.has(candidate.id) &&
            same(candidate.type.entityId, prop.type.entityId) &&
            !same(candidate.value.entityId, prop.value.entityId)
        )
        .map((candidate) => candidate.value.entityId);
      if (storedValueIds.length) {
        warnings.push({
          kind: "prop",
          keyId: prop.type.entityId,
          storedValueIds,
          addedValueId: prop.value.entityId,
          parentTypeIds,
        });
      }
    }
  };
  compareProps(stored.props, entity.props, []);

  const storedReferenceIds = new Set(stored.references.map((reference) => reference.id));
  for (const reference of entity.references) {
    if (storedReferenceIds.has(reference.id)) {
      continue;
    }
    const storedValueIds = entity.references
      .filter(
        (candidate) =>
          storedReferenceIds.has(candidate.id) &&
          same(candidate.resource, reference.resource) &&
          !same(candidate.value, reference.value)
      )
      .map((candidate) => candidate.value);
    if (storedValueIds.length) {
      warnings.push({
        kind: "reference",
        keyId: reference.resource,
        storedValueIds,
        addedValueId: reference.value,
        parentTypeIds: [],
      });
    }
  }

  return warnings;
};

const mergeReferences = (
  stored: IReference[],
  imported: IReference[],
  same: SameEntity,
  skips: AppendSkips
): IReference[] => {
  const merged = [...stored];
  for (const reference of imported) {
    if (merged.some((candidate) => sameReference(candidate, reference, same))) {
      skips.references++;
    } else {
      merged.push(reference);
    }
  }
  return merged;
};

const display = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

export const conflictOf = (path: string, stored: unknown, imported: unknown): AppendConflict => ({
  path,
  label: FIELD_LABELS[path] ?? path,
  stored: display(stored),
  imported: display(imported),
  storedValue: stored,
  importedValue: imported,
  useImported: false,
});

const shapeOf = (value: unknown) =>
  Array.isArray(value) ? "list" : isPlainObject(value) ? "object" : "value";

/**
 * One value against the stored one: an empty stored value is filled, an equal
 * one skipped, a different one a conflict. Returns the value to keep.
 */
const mergeScalar = (
  current: unknown,
  value: unknown,
  path: string,
  skips: AppendSkips,
  conflicts: AppendConflict[]
): unknown => {
  if (isEmpty(current)) {
    return value;
  }
  if (current === value) {
    skips.fields++;
  } else {
    conflicts.push(conflictOf(path, current, value));
  }
  return current;
};

/**
 * Walks the imported data next to the stored data: an empty imported value
 * adds nothing, a list gets the items it lacks, an empty stored value is
 * filled, and two different values are a conflict.
 */
const mergeData = (
  stored: Record<string, unknown>,
  imported: Record<string, unknown>,
  path: string,
  skips: AppendSkips,
  conflicts: AppendConflict[]
): Record<string, unknown> => {
  const merged = { ...stored };
  for (const [key, value] of Object.entries(imported)) {
    const keyPath = `${path}.${key}`;
    if ((path === "data" && SKIPPED_DATA_KEYS.includes(key)) || isEmpty(value)) {
      continue;
    }
    const current = stored[key];
    // a stored value of another shape is never merged into, only chosen over
    if (!isEmpty(current) && shapeOf(current) !== shapeOf(value)) {
      conflicts.push(conflictOf(keyPath, current, value));
      continue;
    }
    if (isPlainObject(value)) {
      const nested = mergeData(
        isPlainObject(current) ? current : {},
        value,
        keyPath,
        skips,
        conflicts
      );
      // an object of empty values, such as a territory's default protocol,
      // adds nothing where the stored entity has none
      if (isPlainObject(current) || Object.keys(nested).length) {
        merged[key] = nested;
      }
    } else if (Array.isArray(value)) {
      const list = Array.isArray(current) ? current : [];
      const missing = value.filter((item) => !list.includes(item));
      if (missing.length) {
        merged[key] = [...list, ...missing];
      } else {
        skips.fields++;
      }
    } else {
      merged[key] = mergeScalar(current, value, keyPath, skips, conflicts);
    }
  }
  return merged;
};

/**
 * The stored entity with what the import adds to it. Duplicates are skipped
 * and counted; a field holding one value that both set differently becomes a
 * conflict, resolved to the stored value until the user picks the other.
 *
 * @param given the fields with a default that the input set itself
 */
export const mergeIntoStored = (
  stored: IEntity,
  imported: IEntity,
  same: SameEntity,
  given: GivenFields
): { entity: IEntity; conflicts: AppendConflict[]; skipped: AppendSkips } => {
  const skipped = emptySkips();
  const conflicts: AppendConflict[] = [];
  const entity: IEntity = { ...stored };

  const labels = [...stored.labels];
  imported.labels.forEach((label, labelIndex) => {
    if (isDuplicateLabel(labels, label)) {
      skipped.labels++;
      return;
    }
    labels.push(label);
    if (labelIndex === 0) {
      conflicts.push(conflictOf("labels[0]", stored.labels[0], label));
    }
  });
  entity.labels = labels;

  const notes = [...stored.notes];
  imported.notes.forEach((note) => {
    if (notes.some((candidate) => sameText(candidate, note))) {
      skipped.notes++;
    } else {
      notes.push(note);
    }
  });
  entity.notes = notes;

  for (const field of SCALAR_FIELDS) {
    const value = imported[field];
    if (isEmpty(value) || (field === "language" && !given.language)) {
      continue;
    }
    (entity as unknown as Record<string, unknown>)[field] = mergeScalar(
      stored[field],
      value,
      field,
      skipped,
      conflicts
    );
  }

  const data: Record<string, unknown> = { ...imported.data };
  if (!given.logicalType) {
    delete data.logicalType;
  }
  entity.data = mergeData(stored.data ?? {}, data, "data", skipped, conflicts);
  // the order among the children is not compared: it changes whenever the
  // tree is reordered, and a territory that moves goes after its new siblings
  const storedParentId = parentTerritoryId(stored);
  const importedParentId = parentTerritoryId(imported);
  if (storedParentId && importedParentId) {
    if (storedParentId === importedParentId) {
      skipped.fields++;
    } else {
      conflicts.push(conflictOf(PARENT_PATH, storedParentId, importedParentId));
    }
  }
  entity.props = mergeProps(stored.props, imported.props, same, skipped, conflicts, given.props);
  entity.references = mergeReferences(stored.references, imported.references, same, skipped);

  return { entity, conflicts, skipped };
};

/**
 * The entity with one conflict settled. Both main labels stay: the one not
 * picked becomes an alternative label, unless it was deleted in Detail.
 */
export const applyConflictChoice = (
  entity: IEntity,
  conflict: AppendConflict,
  useImported: boolean
): IEntity => {
  const value = useImported ? conflict.imported : conflict.stored;
  const propId = propConflictId(conflict.path);
  if (propId) {
    const chosen = (useImported ? conflict.importedValue : conflict.storedValue) as Record<
      string,
      unknown
    >;
    return {
      ...entity,
      props: updateProp(entity.props, propId, (prop) => {
        const out = structuredClone(prop);
        Object.entries(chosen).forEach(([modifier, value]) =>
          setAtPath(out, modifier, structuredClone(value))
        );
        return out;
      }),
    };
  }
  if (conflict.path === "labels[0]") {
    const other = useImported ? conflict.stored : conflict.imported;
    const rest = entity.labels.filter((label) => label !== value && label !== other);
    const kept = entity.labels.includes(other) ? [other] : [];
    return { ...entity, labels: [value, ...rest, ...kept] };
  }
  // conflicts sit on top-level fields or in data, so copying data keeps the
  // entity given unchanged
  const out = { ...entity, data: structuredClone(entity.data) };
  setAtPath(
    out,
    conflict.path,
    structuredClone(useImported ? conflict.importedValue : conflict.storedValue)
  );
  return out;
};

/**
 * Gives the metaprops and references that match stored ones the stored ids
 * back, as the import generates ids for nested objects anew.
 */
export const keepStoredIds = (stored: IEntity, entity: IEntity): IEntity => {
  const sameId: SameEntity = (storedId, importedId) => storedId === importedId;
  const keepPropIds = (storedProps: IProp[], props: IProp[]): IProp[] => {
    const unused = [...storedProps];
    return props.map((prop) => {
      const matchIndex = unused.findIndex((candidate) => sameProp(candidate, prop, sameId));
      if (matchIndex === -1) {
        return prop;
      }
      const [match] = unused.splice(matchIndex, 1);
      return { ...prop, id: match.id, children: keepPropIds(match.children, prop.children) };
    });
  };
  const unusedReferences = [...stored.references];
  const references = entity.references.map((reference) => {
    const matchIndex = unusedReferences.findIndex(
      (candidate) =>
        candidate.resource === reference.resource && candidate.value === reference.value
    );
    if (matchIndex === -1) {
      return reference;
    }
    const [match] = unusedReferences.splice(matchIndex, 1);
    return { ...reference, id: match.id };
  });
  return { ...entity, props: keepPropIds(stored.props, entity.props), references };
};

/** Whether the stored entity was saved again since `known` was read. */
export const isStale = (known: IEntity, current: IEntity) =>
  String(known.updatedAt) !== String(current.updatedAt);

// the fields an append may change
const APPEND_FIELDS = [
  "labels",
  "detail",
  "language",
  "status",
  "notes",
  "legacyId",
  "data",
  "props",
  "references",
] as const;

// The server merges an update's data into the stored data, so leaving a key
// out keeps the stored value. A territory update carrying `parent` reorders it
// among its siblings even when the order is unchanged.
const withoutSkippedData = (data: object | undefined) =>
  Object.fromEntries(
    Object.entries(data ?? {}).filter(([key]) => !SKIPPED_DATA_KEYS.includes(key))
  );

/**
 * The fields of the appended entity that differ from the stored entity. The
 * database and the import order object keys differently, so key order is no
 * difference.
 */
export const appendChanges = (stored: IEntity, entity: IEntity): Partial<IEntity> => {
  const changes: Partial<IEntity> = {};
  for (const field of APPEND_FIELDS) {
    const [storedValue, value] =
      field === "data"
        ? [withoutSkippedData(stored.data), withoutSkippedData(entity.data)]
        : [stored[field], entity[field]];
    if (!sameJson(storedValue, value)) {
      (changes as Record<string, unknown>)[field] = value;
    }
  }
  // the server puts a territory with a new parent after its new siblings
  const parentId = parentTerritoryId(entity);
  if (parentId && parentId !== parentTerritoryId(stored)) {
    changes.data = {
      ...changes.data,
      parent: { territoryId: parentId, order: EntityEnums.Order.Last },
    };
  }
  return changes;
};

// The server merges an update's data into the stored data, so a key the
// append filled is set back to null rather than left out.
const revertData = (
  stored: Record<string, unknown>,
  appended: Record<string, unknown>
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(appended).map(([key, value]) => [
      key,
      isPlainObject(value)
        ? revertData(isPlainObject(stored[key]) ? stored[key] : {}, value)
        : stored[key] ?? null,
    ])
  );

/** The stored values of the changed fields, to undo an append. */
export const storedFields = (stored: IEntity, changes: Partial<IEntity>): Partial<IEntity> =>
  Object.fromEntries(
    Object.keys(changes).map((field) => [
      field,
      field === "data"
        ? revertData(stored.data ?? {}, changes.data ?? {})
        : stored[field as keyof IEntity] ?? "",
    ])
  ) as Partial<IEntity>;

const SKIP_NAMES: [keyof AppendSkips, string, string][] = [
  ["labels", "label", "labels"],
  ["notes", "note", "notes"],
  ["fields", "field", "fields"],
  ["props", "metaprop", "metaprops"],
  ["references", "reference", "references"],
  ["relations", "relation", "relations"],
  ["values", "Value", "Values"],
];

/** "2 metaprops, 1 reference", or "" when nothing was skipped */
export const describeSkips = (skips: AppendSkips): string =>
  SKIP_NAMES.filter(([key]) => skips[key] > 0)
    .map(([key, singular, plural]) => count(skips[key], singular, plural))
    .join(", ");
