import { EntityEnums, RelationEnums } from "@inkvisitor/shared/enums";
import { IEntity, Relation } from "@inkvisitor/shared/types";
import { v4 as uuidv4 } from "uuid";
import {
  className,
  enumList,
  isEnumValue,
  isEntityClass,
  isNonEmptyString,
  isPlainObject,
  quote,
  unique,
} from "./helpers";
import { EdgeGraph, addForwardEdges, loadForwardClosure } from "./relationGraph";
import {
  ImportDataSource,
  ImportEntity,
  ImportIssue,
  ImportRelationItem,
  StoredRelationChanges,
} from "./types";

const RELATION_KEYS = ["type", "entityIds", "id", "order", "certainty", "subtrees"];

// Tree types whose edges chain within the type: a Superclass of a Superclass
const CHAIN_TYPES = [
  RelationEnums.Type.Superclass,
  RelationEnums.Type.SuperordinateEntity,
  RelationEnums.Type.Holonym,
  RelationEnums.Type.Implication,
];
// Tree types whose tree continues through the Superclass tree of their target
// concept, as Detail shows it (getSuperclassTrees on the server)
const SUPERCLASS_FOLLOWED_TYPES = [
  RelationEnums.Type.Classification,
  RelationEnums.Type.ActionEventEquivalent,
];

const ruleOf = (type: RelationEnums.Type) => Relation.RelationRules[type]!;

/** Equal for two relations of one type that link the same entities. */
export const relationKey = ({ type, entityIds }: Pick<Relation.IRelation, "type" | "entityIds">) =>
  `${type}:${ruleOf(type).asymmetrical ? entityIds.join(">") : [...entityIds].sort().join("|")}`;

/**
 * Whether the relation is one of the entity's own: a directional relation is
 * the own of the entity it starts at, any other of each of its members.
 */
export const isOwnRelation = (relation: Relation.IRelation, entityId: string) =>
  ruleOf(relation.type).asymmetrical
    ? relation.entityIds[0] === entityId
    : relation.entityIds.includes(entityId);

/**
 * Reads the "relations" list of every input entity into relation objects,
 * checking only what needs no knowledge of the entities involved.
 */
export const normalizeRelationItems = (
  entities: ImportEntity[]
): { items: ImportRelationItem[]; errors: ImportIssue[]; notes: ImportIssue[] } => {
  const items: ImportRelationItem[] = [];
  const errors: ImportIssue[] = [];
  const notes: ImportIssue[] = [];

  for (const { index, entity, rawRelations } of entities) {
    rawRelations.forEach(({ path, raw }) => {
      const issue = (subPath: string, message: string): ImportIssue => ({
        entityIndex: index,
        label: entity.labels[0],
        path: `${path}${subPath}`,
        message,
      });
      const errorCountBefore = errors.length;

      if (!isPlainObject(raw)) {
        errors.push(issue("", 'must be an object with "type" and "entityIds"'));
        return;
      }

      Object.keys(raw)
        .filter((key) => !RELATION_KEYS.includes(key))
        .forEach((key) => errors.push(issue(`.${key}`, "unknown field")));

      const type = raw.type;
      if (!isEnumValue(RelationEnums.Type, type)) {
        errors.push(
          issue(".type", `must be one of ${enumList(RelationEnums.Type)}; got ${quote(type)}`)
        );
        return;
      }
      const rule = ruleOf(type);

      // A relation may leave out the entity it is listed under - the only way
      // to give relations to an entity whose id the import generates. It is
      // then added as the first id: a directional relation starts at it, and
      // a synonym group gets it as a member.
      let entityIds: string[] = [];
      if (!Array.isArray(raw.entityIds) || !raw.entityIds.every(isNonEmptyString)) {
        errors.push(issue(".entityIds", "must be a list of entity ids"));
      } else {
        entityIds = raw.entityIds as string[];
        if (rule.cloudType ? !entityIds.includes(entity.id) : entityIds.length === 1) {
          entityIds = [entity.id, ...entityIds];
        }
        if (rule.cloudType ? entityIds.length < 2 : entityIds.length !== 2) {
          errors.push(
            issue(
              ".entityIds",
              rule.cloudType
                ? `${rule.label} needs at least one other entity id`
                : `${rule.label} needs the other entity's id, or both ids`
            )
          );
        }
      }

      let certainty = EntityEnums.Certainty.Certain;
      if (raw.certainty !== undefined) {
        if (type !== RelationEnums.Type.Identification) {
          errors.push(issue(".certainty", "only an Identification has a certainty"));
        } else if (isEnumValue(EntityEnums.Certainty, raw.certainty)) {
          certainty = raw.certainty;
        } else {
          errors.push(
            issue(
              ".certainty",
              `must be one of ${enumList(EntityEnums.Certainty)}; got ${quote(raw.certainty)}`
            )
          );
        }
      }

      if (Array.isArray(raw.subtrees) && raw.subtrees.length > 0) {
        notes.push(
          issue(".subtrees", "ignored; the app shows the rest of the tree on its own")
        );
      }

      if (errors.length > errorCountBefore) {
        return;
      }

      // the id and order of the input are not reused: relation ids are
      // generated anew and the server orders relations on its own
      const relation: Relation.IRelation =
        type === RelationEnums.Type.Identification
          ? ({
              id: uuidv4(),
              type,
              entityIds,
              certainty,
            } as Relation.IIdentification)
          : { id: uuidv4(), type, entityIds };

      items.push({ ownerIndex: index, path, relation });
    });
  }

  return { items, errors, notes };
};

/** Whether the classes of a relation fit one of the patterns of its type. */
const classPatternError = (
  rule: Relation.RelationRule,
  classes: EntityEnums.Class[]
): string | null => {
  const disabled = classes.filter((entityClass) => rule.disabledEntities?.includes(entityClass));
  if (disabled.length) {
    return `${rule.label} can't link ${unique(disabled).map(className).join(" or ")} entities`;
  }
  if (rule.allowedEntitiesPattern.length === 0) {
    return null;
  }

  const fits = rule.allowedEntitiesPattern.some((pattern) =>
    rule.cloudType
      ? classes.every((entityClass) => entityClass === pattern[0])
      : pattern.length === classes.length &&
        pattern.every((entityClass, position) => entityClass === classes[position])
  );
  if (fits) {
    return null;
  }

  const separator = rule.asymmetrical ? " → " : " – ";
  const allowed = rule.allowedEntitiesPattern
    .map((pattern) =>
      rule.cloudType
        ? `${className(pattern[0])} only`
        : pattern.map(className).join(separator)
    )
    .join(", ");
  return `${rule.label} links ${allowed}; got ${classes.map(className).join(separator)}`;
};

interface RelationEntry {
  item: ImportRelationItem;
  relation: Relation.IRelation;
}

/** An imported relation that takes the place of stored ones of an appended entity. */
export interface FoundRelationConflict {
  // the appended entity whose append panel shows the conflict
  appendedId: string;
  relationId: string;
  stored: Relation.IRelation[];
}

/**
 * An imported tree relation of an appended entity that only the entity's own
 * stored relations of its type imply, which replace mode can unlink.
 */
export interface FoundImpliedRelation {
  appendedId: string;
  relationId: string;
  // the stored relations that imply it
  via: Relation.IRelation[];
}

interface TreeEdge {
  from: string;
  to: string;
  entry: RelationEntry;
}

/**
 * Checks the relations against the entities they link and the relations
 * already in the database, and settles which relations get created:
 * duplicates merge, synonym groups sharing a member merge, and tree edges the
 * rest of the tree already implies are dropped (only the first level of a
 * tree is stored; the app derives the rest when it shows the tree).
 */
export const validateRelations = async (
  items: ImportRelationItem[],
  entities: ImportEntity[],
  existing: Map<string, IEntity>,
  source: Pick<ImportDataSource, "getForwardRelations">,
  // input entities appended to stored ones: in the input and in the database
  appendIds: Set<string> = new Set(),
  // the stored relations the drafts unlink or edit, which Import writes first
  storedChanges: StoredRelationChanges = { deleted: [], updated: [] },
  // whether a relation that takes the place of stored ones of an appended
  // entity is a conflict for the user to settle, an error when it is not; and
  // whether an edge only stored edges of its appended source imply stays,
  // see step 5
  allowConflicts = false
): Promise<{
  relations: Relation.IRelation[];
  errors: ImportIssue[];
  notes: ImportIssue[];
  // relations the database already holds, by the input entity they were under
  skipped: ImportRelationItem[];
  conflicts: FoundRelationConflict[];
  implied: FoundImpliedRelation[];
}> => {
  const errors: ImportIssue[] = [];
  const notes: ImportIssue[] = [];
  const skipped: ImportRelationItem[] = [];
  const conflicts: FoundRelationConflict[] = [];
  const implied: FoundImpliedRelation[] = [];

  const batch = new Map(entities.map((item) => [item.entity.id, item]));
  const byIndex = new Map(entities.map((item) => [item.index, item]));
  const isNew = (entityId: string) => batch.has(entityId);
  const isStored = (entityId: string) => !isNew(entityId) || appendIds.has(entityId);
  const entityOf = (entityId: string) => batch.get(entityId)?.entity ?? existing.get(entityId);
  const labelOf = (entityId: string) => quote(entityOf(entityId)?.labels[0] ?? entityId);

  // The stored relations as they are once Import has written the drafts'
  // changes to them: an unlinked one is gone, an edited one is in its edited
  // form. Every check against the database reads them through fetchForward.
  const deletedIds = new Set(storedChanges.deleted.map((relation) => relation.id));
  const edited = storedChanges.updated.map(
    ({ before, changes }) => ({ ...before, ...changes }) as Relation.IRelation
  );
  const editedById = new Map(edited.map((relation) => [relation.id, relation]));

  // several steps ask for the stored relations of one entity and type
  const forwardRequests = new Map<string, Promise<Relation.IRelation[]>>();
  const fetchForward = (entityId: string, type: RelationEnums.Type) => {
    const key = `${type}:${entityId}`;
    if (!forwardRequests.has(key)) {
      // forward: the entity's own relations of the type
      const isForward = (relation: Relation.IRelation) =>
        relation.type === type && isOwnRelation(relation, entityId);
      forwardRequests.set(
        key,
        source.getForwardRelations(entityId, type).then((stored) => {
          const kept = stored
            .filter((relation) => !deletedIds.has(relation.id))
            .map((relation) => editedById.get(relation.id) ?? relation)
            .filter(isForward);
          const keptIds = new Set(kept.map((relation) => relation.id));
          return [
            ...kept,
            ...edited.filter((relation) => isForward(relation) && !keptIds.has(relation.id)),
          ];
        })
      );
    }
    return forwardRequests.get(key)!;
  };

  const issue = (item: ImportRelationItem, message: string, subPath = ""): ImportIssue => ({
    entityIndex: item.ownerIndex,
    label: byIndex.get(item.ownerIndex)?.entity.labels[0],
    path: `${item.path}${subPath}`,
    message,
  });

  const describe = ({ type, entityIds }: Relation.IRelation) => {
    const rule = ruleOf(type);
    return rule.asymmetrical
      ? `${rule.label} ${entityIds.map(labelOf).join(" → ")}`
      : `${rule.label} ${entityIds.map(labelOf).join(", ")}`;
  };

  // 1. each relation on its own
  const accepted: ImportRelationItem[] = [];
  for (const item of items) {
    const { type, entityIds } = item.relation;
    const rule = ruleOf(type);
    const owner = byIndex.get(item.ownerIndex)!;

    const missing = entityIds.filter((entityId) => !isNew(entityId) && !existing.has(entityId));
    if (missing.length) {
      missing.forEach((entityId) =>
        errors.push(
          issue(item, `UUID ${quote(entityId)} not found in the database or the input`, ".entityIds")
        )
      );
      continue;
    }

    const template = entityIds.find((entityId) => !isNew(entityId) && existing.get(entityId)!.isTemplate);
    if (template) {
      errors.push(
        issue(item, `${labelOf(template)} is a template; templates can't be linked`, ".entityIds")
      );
      continue;
    }

    if (!rule.selfLoop && new Set(entityIds).size !== entityIds.length) {
      errors.push(issue(item, `${rule.label} can't link an entity to itself`, ".entityIds"));
      continue;
    }

    // a directional relation belongs to the entity it starts at, and Detail
    // sets it only there, so the import adds one only to an entity of the input
    if (rule.asymmetrical && !isNew(entityIds[0])) {
      notes.push(
        issue(
          item,
          `${describe(item.relation)}: ignored, ${labelOf(entityIds[0])} is an existing entity; add it in its Detail`
        )
      );
      continue;
    }
    if (!rule.treeType && !entityIds.includes(owner.entity.id)) {
      errors.push(issue(item, "must include the id of this entity", ".entityIds"));
      continue;
    }

    const classes = entityIds.map((entityId) => entityOf(entityId)!.class);
    // an entity with an invalid class is already reported by the entity checks
    if (classes.every(isEntityClass)) {
      const classError = classPatternError(rule, classes);
      if (classError) {
        errors.push(issue(item, classError, ".entityIds"));
        continue;
      }
    }

    accepted.push(item);
  }

  // 2. merge duplicates and synonym groups that share a member
  const synonymGroups: { ids: Set<string>; items: ImportRelationItem[] }[] = [];
  for (const item of accepted.filter((item) => item.relation.type === RelationEnums.Type.Synonym)) {
    const overlapping = synonymGroups.filter((group) =>
      item.relation.entityIds.some((entityId) => group.ids.has(entityId))
    );
    const merged = {
      ids: new Set([...overlapping.flatMap((group) => [...group.ids]), ...item.relation.entityIds]),
      items: [...overlapping.flatMap((group) => group.items), item],
    };
    overlapping.forEach((group) => synonymGroups.splice(synonymGroups.indexOf(group), 1));
    synonymGroups.push(merged);
  }

  let entries: RelationEntry[] = [];
  const seenKeys = new Map<string, ImportRelationItem>();
  for (const item of accepted) {
    const { type, entityIds } = item.relation;

    if (type === RelationEnums.Type.Synonym) {
      const group = synonymGroups.find((candidate) => candidate.items.includes(item))!;
      const firstItem = accepted.find((candidate) => group.items.includes(candidate))!;
      if (firstItem !== item) {
        continue;
      }
      const relation: Relation.IRelation = { id: uuidv4(), type, entityIds: [...group.ids] };
      if (group.items.length > 1) {
        notes.push(
          issue(item, `synonym relations merged into one group: ${relation.entityIds.map(labelOf).join(", ")}`)
        );
      }
      entries.push({ item, relation });
      continue;
    }

    const key = relationKey(item.relation);
    const first = seenKeys.get(key);
    if (first) {
      notes.push(
        issue(item, `duplicate of ${first.path} of entity ${first.ownerIndex}, merged into it`)
      );
      continue;
    }
    seenKeys.set(key, item);
    entries.push({ item, relation: item.relation });
  }

  // the appended entity whose append panel shows a conflict of the relation:
  // the entity it is listed under, or else the first appended member
  const appendedHolder = ({ item, relation }: RelationEntry, candidates: string[]) => {
    const ownerId = byIndex.get(item.ownerIndex)!.entity.id;
    return candidates.includes(ownerId)
      ? ownerId
      : relation.entityIds.find((entityId) => candidates.includes(entityId))!;
  };

  // 2b. relations of appended entities the database already holds. An
  // Identification stored with another certainty is a conflict, as an
  // Identification holds one certainty.
  const isStoredAlready = async (entry: RelationEntry) => {
    const { relation } = entry;
    const rule = ruleOf(relation.type);
    // a directional relation is stored with the entity it starts at
    const entityId = rule.asymmetrical
      ? relation.entityIds[0]
      : relation.entityIds.find((member) => appendIds.has(member));
    if (!entityId || !appendIds.has(entityId)) {
      return false;
    }
    const match = (await fetchForward(entityId, relation.type)).find((candidate) =>
      rule.cloudType
        ? relation.entityIds.every((member) => candidate.entityIds.includes(member))
        : relationKey(candidate) === relationKey(relation)
    );
    if (
      match &&
      allowConflicts &&
      relation.type === RelationEnums.Type.Identification &&
      (match as Relation.IIdentification).certainty !==
        (relation as Relation.IIdentification).certainty
    ) {
      conflicts.push({
        appendedId: appendedHolder(
          entry,
          relation.entityIds.filter((member) => appendIds.has(member))
        ),
        relationId: relation.id,
        stored: [match],
      });
      return false;
    }
    return !!match;
  };
  const storedAlready = await Promise.all(entries.map(isStoredAlready));
  skipped.push(...entries.filter((_, index) => storedAlready[index]).map((entry) => entry.item));
  entries = entries.filter((_, index) => !storedAlready[index]);

  // 3. tree edges, with the database edges around them
  const treeEdges = new Map<RelationEnums.Type, TreeEdge[]>();
  for (const entry of entries) {
    if (ruleOf(entry.relation.type).treeType) {
      const edges = treeEdges.get(entry.relation.type) ?? [];
      edges.push({ from: entry.relation.entityIds[0], to: entry.relation.entityIds[1], entry });
      treeEdges.set(entry.relation.type, edges);
    }
  }
  const edgesOf = (type: RelationEnums.Type) => treeEdges.get(type) ?? [];

  // first level of Classification / Action-event equivalent: the input edges
  // plus those the existing sources already have
  const firstHopGraphs = new Map<RelationEnums.Type, EdgeGraph>();
  for (const type of SUPERCLASS_FOLLOWED_TYPES) {
    const databaseGraph = new EdgeGraph();
    const existingSources = unique(edgesOf(type).map(({ from }) => from)).filter(isStored);
    await Promise.all(
      existingSources.map((entityId) =>
        addForwardEdges(databaseGraph, type, entityId, fetchForward)
      )
    );

    const graph = new EdgeGraph();
    edgesOf(type).forEach(({ from, to }) => graph.addEdge(from, to));
    existingSources.forEach((entityId) =>
      databaseGraph.successors(entityId).forEach((target) => graph.addEdge(entityId, target))
    );
    firstHopGraphs.set(type, graph);
  }

  const chainGraphs = new Map<RelationEnums.Type, EdgeGraph>();
  for (const type of CHAIN_TYPES) {
    const graph = new EdgeGraph();
    const startIds = edgesOf(type).flatMap(({ from, to }) => [from, to]);
    edgesOf(type).forEach(({ from, to }) => graph.addEdge(from, to));
    if (type === RelationEnums.Type.Superclass) {
      for (const followedType of SUPERCLASS_FOLLOWED_TYPES) {
        edgesOf(followedType).forEach(({ from }) =>
          startIds.push(...firstHopGraphs.get(followedType)!.successors(from))
        );
      }
    }
    if (startIds.length) {
      await loadForwardClosure(
        graph,
        type,
        startIds,
        (entityId) => !isStored(entityId),
        fetchForward
      );
    }
    chainGraphs.set(type, graph);
  }

  // 4. loops: a new edge from → to closes one when `from` is reachable from `to`
  const typesWithLoops = new Set<RelationEnums.Type>();
  for (const type of CHAIN_TYPES) {
    const graph = chainGraphs.get(type)!;
    const reportedLoops = new Set<string>();

    for (const edge of edgesOf(type)) {
      const back = graph.findPath(edge.to, edge.from);
      if (!back) {
        continue;
      }
      const loop = [edge.from, ...back];
      const loopKey = unique(loop).sort().join("|");
      if (reportedLoops.has(loopKey)) {
        continue;
      }
      reportedLoops.add(loopKey);
      typesWithLoops.add(type);

      const lines = loop.slice(0, -1).map((node, position) => {
        const next = loop[position + 1];
        const inputEdge = edgesOf(type).find(({ from, to }) => from === node && to === next);
        const origin = inputEdge ? `JSON, entity ${inputEdge.entry.item.ownerIndex}` : "database";
        return `  ${labelOf(node)} → ${labelOf(next)}   (${origin})`;
      });
      errors.push({ message: `${ruleOf(type).label} loop:\n${lines.join("\n")}` });
    }
  }

  // 5. keep the first level only: an edge is dropped when its target is
  // reachable through another edge of the same source. An edge of an appended
  // entity that only its stored edges imply, none of which the input gives,
  // stays as implied: the drafts skip it while one of those stays.
  const dropped = new Set<RelationEntry>();
  const isGiven = (type: RelationEnums.Type, from: string, to: string) => {
    const key = relationKey({ type, entityIds: [from, to] });
    return (
      edgesOf(type).some(({ entry }) => relationKey(entry.item.relation) === key) ||
      skipped.some(({ relation }) => relationKey(relation) === key)
    );
  };
  const dropImplied = async (edge: TreeEdge, firstHop: EdgeGraph, tree: EdgeGraph) => {
    const type = edge.entry.relation.type;
    const vias = firstHop
      .successors(edge.from)
      .filter((via) => via !== edge.to && tree.findPath(via, edge.to));
    if (!vias.length) {
      return;
    }
    const via =
      allowConflicts &&
      appendIds.has(edge.from) &&
      !vias.some((target) => isGiven(type, edge.from, target))
        ? (await fetchForward(edge.from, type)).filter((relation) =>
            vias.includes(relation.entityIds[1])
          )
        : [];
    if (via.length) {
      implied.push({ appendedId: edge.from, relationId: edge.entry.relation.id, via });
      notes.push(
        issue(
          edge.entry.item,
          `${describe(edge.entry.relation)}: implied via ${vias.map(labelOf).join(", ")} by a stored relation; Import skips it while that relation stays`
        )
      );
      return;
    }
    dropped.add(edge.entry);
    notes.push(
      issue(
        edge.entry.item,
        `${describe(edge.entry.relation)}: ignored, already implied via ${labelOf(vias[0])}`
      )
    );
  };
  for (const type of CHAIN_TYPES) {
    if (!typesWithLoops.has(type)) {
      const graph = chainGraphs.get(type)!;
      for (const edge of edgesOf(type)) {
        await dropImplied(edge, graph, graph);
      }
    }
  }
  if (!typesWithLoops.has(RelationEnums.Type.Superclass)) {
    for (const type of SUPERCLASS_FOLLOWED_TYPES) {
      for (const edge of edgesOf(type)) {
        await dropImplied(
          edge,
          firstHopGraphs.get(type)!,
          chainGraphs.get(RelationEnums.Type.Superclass)!
        );
      }
    }
  }

  const kept = entries.filter((entry) => !dropped.has(entry));

  // 6. types that allow a single relation per entity; synonyms are exempt, the
  // server merges their groups instead. A stored member of a symmetrical
  // relation, appended or not, counts the relations it has in the database,
  // and a directional relation counts those its first member starts. The
  // first imported relation of an appended entity takes the place of its
  // stored ones, as a conflict. An implied one raises none, as the drafts skip
  // it while the stored relations that imply it stay.
  const impliedIds = new Set(implied.map(({ relationId }) => relationId));
  const isSingle = (type: RelationEnums.Type) => {
    const rule = ruleOf(type);
    return !rule.multiple && !rule.cloudType;
  };
  const countedIdsOf = ({ type, entityIds }: Relation.IRelation) =>
    ruleOf(type).asymmetrical ? [entityIds[0]] : unique(entityIds);
  const storedSingles = new Map<string, Relation.IRelation[]>();
  await Promise.all(
    kept
      .filter(({ relation }) => isSingle(relation.type))
      .flatMap(({ relation }) =>
        countedIdsOf(relation)
          .filter(isStored)
          .map(async (entityId) => {
            const stored = await fetchForward(entityId, relation.type);
            storedSingles.set(`${relation.type}:${entityId}`, stored);
          })
      )
  );
  const importedCounts = new Map<string, number>();
  for (const entry of kept) {
    const { type } = entry.relation;
    const rule = ruleOf(type);
    if (!isSingle(type)) {
      continue;
    }
    const replaced: Relation.IRelation[] = [];
    const replacedOf: string[] = [];
    let refused = false;
    for (const entityId of countedIdsOf(entry.relation)) {
      const key = `${type}:${entityId}`;
      const imported = importedCounts.get(key) ?? 0;
      importedCounts.set(key, imported + 1);
      const stored = storedSingles.get(key) ?? [];
      const replaces = allowConflicts && appendIds.has(entityId) && stored.length > 0;
      if ((replaces ? 0 : stored.length) + imported + 1 === 2) {
        refused = true;
        errors.push(
          issue(
            entry.item,
            `${labelOf(entityId)} can have only one ${rule.label} relation`,
            ".entityIds"
          )
        );
      } else if (replaces && imported === 0) {
        replaced.push(...stored);
        replacedOf.push(entityId);
      }
    }
    if (!refused && replaced.length && !impliedIds.has(entry.relation.id)) {
      conflicts.push({
        appendedId: appendedHolder(entry, replacedOf),
        relationId: entry.relation.id,
        stored: replaced.filter(
          (relation, index) => replaced.findIndex((other) => other.id === relation.id) === index
        ),
      });
    }
  }

  // 7. new synonyms joining synonym groups already in the database
  await Promise.all(
    kept
      .filter((entry) => entry.relation.type === RelationEnums.Type.Synonym)
      .map(async (entry) => {
        const members = entry.relation.entityIds.filter(isStored);
        const groups = (
          await Promise.all(
            members.map((entityId) => fetchForward(entityId, RelationEnums.Type.Synonym))
          )
        ).flat();
        if (groups.length) {
          const joined = unique(groups.flatMap((group) => group.entityIds));
          notes.push(
            issue(
              entry.item,
              `${describe(entry.relation)}: joins the synonyms already in the database (${joined.length} entities in all)`
            )
          );
        }
      })
  );

  // a conflict of a relation dropped by a later step goes with it
  const keptIds = new Set(kept.map((entry) => entry.relation.id));
  return {
    relations: kept.map((entry) => entry.relation),
    errors,
    notes,
    skipped,
    conflicts: conflicts.filter((conflict) => keptIds.has(conflict.relationId)),
    implied,
  };
};
