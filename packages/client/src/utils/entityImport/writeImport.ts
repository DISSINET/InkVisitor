import { RelationEnums } from "@inkvisitor/shared/enums";
import { IEntity, Relation } from "@inkvisitor/shared/types";
import { appendChanges, isStale, storedFields } from "./appendMerge";
import { errorMessage, quote, sameJson, staleMessage, unique } from "./helpers";
import { ImportDataSource, ImportIssue, ImportPlan } from "./types";

export interface ImportWriteApi extends ImportDataSource {
  // every stored relation of the entity, the ones pointing at it included
  getRelations: (entityId: string) => Promise<Relation.IRelation[]>;
  createEntity: (entity: IEntity) => Promise<void>;
  updateEntity: (entityId: string, changes: Partial<IEntity>) => Promise<void>;
  createRelation: (relation: Relation.IRelation) => Promise<void>;
  updateRelation: (relationId: string, changes: Partial<Relation.IRelation>) => Promise<void>;
  deleteRelation: (relationId: string) => Promise<void>;
  // resolves to the ids the server did not delete
  deleteEntities: (entityIds: string[]) => Promise<string[]>;
}

export type ImportWriteOutcome =
  | {
      status: "created";
      entityIds: string[];
      appendedIds: string[];
      relationCount: number;
      // stored relations of appended entities the drafts changed or unlinked
      updatedRelationCount: number;
      deletedRelationCount: number;
    }
  // an input id was taken, or an appended entity or a stored relation the
  // drafts change was saved, while the drafts were open; nothing was written
  | { status: "conflict"; errors: ImportIssue[] }
  | {
      status: "rolledBack";
      failure: string;
      entityCount: number;
      // the appended entities put back as they were stored
      revertedAppendIds: string[];
      relationCount: number;
      // stored relations changed or unlinked, then put back
      storedRelationCount: number;
    }
  | { status: "rollbackFailed"; failure: string; leftovers: string[] };

/**
 * Creates the planned entities, appends to the stored ones, writes the edits
 * to their stored relations, then creates the relations, one request at a
 * time. On the first failed write everything
 * written so far is undone, so an import lands whole or not at all.
 *
 * Creating or changing a synonym relation makes the server merge every
 * synonym group sharing a member into it and delete those groups, so the
 * groups of existing entities are recorded before each synonym write and
 * restored, ids included, by the rollback.
 */
export const writeImport = async (
  plan: ImportPlan,
  api: ImportWriteApi,
  onProgress: (done: number, total: number) => void = () => {}
): Promise<ImportWriteOutcome> => {
  const entityById = new Map<string, IEntity>([
    ...Object.entries(plan.existingEntities),
    ...plan.entities.map((entity) => [entity.id, entity] as const),
  ]);
  const labelOf = (entityId: string) => quote(entityById.get(entityId)?.labels[0] ?? entityId);

  const describeStored = (relation: Relation.IRelation) =>
    `stored relation ${Relation.RelationRules[relation.type]!.label} ${relation.entityIds
      .map(labelOf)
      .join(", ")}`;
  const plannedIssue = (entityId: string) => {
    const planned = plan.entities.findIndex((candidate) => candidate.id === entityId);
    return { entityIndex: planned + 1, label: plan.entities[planned]?.labels[0], entityId };
  };

  const { updated: toUpdate, deleted: toDelete } = plan.storedRelationChanges ?? {
    updated: [],
    deleted: [],
  };

  // Nothing is written when an id was taken, or an appended entity or a
  // stored relation the drafts change was saved, since the drafts loaded it.
  const found = await api.getEntities(plan.entities.map((entity) => entity.id));
  const errors: ImportIssue[] = found
    .filter((entity) => {
      const append = plan.appends[entity.id];
      return !append || isStale(append.stored, entity);
    })
    .map((entity) =>
      plan.appends[entity.id]
        ? {
            ...plannedIssue(entity.id),
            path: "id",
            message: staleMessage(quote(entity.labels[0])),
            stale: true,
          }
        : {
            ...plannedIssue(entity.id),
            path: "id",
            message: `id ${quote(entity.id)} was created in the database while the drafts were open`,
          }
    );
  // each stored relation is checked through the appended draft it belongs to,
  // which may be left out of the import
  const leftOutOwners = plan.storedRelationChanges?.leftOutOwners ?? {};
  const touched = [...toUpdate.map(({ before }) => before), ...toDelete].map((relation) => ({
    relation,
    ownerId:
      relation.entityIds.find((entityId) => entityId in plan.appends) ??
      leftOutOwners[relation.id] ??
      relation.entityIds[0],
  }));
  const ownerIds = unique(touched.map(({ ownerId }) => ownerId));
  const current = new Map(
    (await Promise.all(ownerIds.map((entityId) => api.getRelations(entityId))))
      .flat()
      .map((relation) => [relation.id, relation])
  );
  const staleOwners = new Set(errors.map((issue) => issue.entityId));
  for (const { relation, ownerId } of touched) {
    const now = current.get(relation.id);
    if ((!now || !sameJson(now, relation)) && !staleOwners.has(ownerId)) {
      staleOwners.add(ownerId);
      errors.push({
        ...plannedIssue(ownerId),
        message: staleMessage(describeStored(relation)),
        stale: true,
      });
    }
  }
  if (errors.length) {
    return { status: "conflict", errors };
  }

  const toCreate = plan.entities.filter((entity) => !plan.appends[entity.id]);
  const toAppend = plan.entities
    .filter((entity) => plan.appends[entity.id])
    .map((entity) => ({
      entity,
      changes: appendChanges(plan.appends[entity.id].stored, entity),
    }))
    .filter(({ changes }) => Object.keys(changes).length > 0);
  const total =
    toCreate.length + toAppend.length + toUpdate.length + toDelete.length + plan.relations.length;
  let done = 0;
  const createdEntityIds: string[] = [];
  const appendedIds: string[] = [];
  const createdRelationIds: string[] = [];
  const updatedRelations: Relation.IRelation[] = [];
  const deletedRelations: Relation.IRelation[] = [];
  // relations of this import the server already deleted by merging them
  const mergedAwayRelationIds = new Set<string>();
  const replacedSynonymGroups: Relation.IRelation[] = [];
  // groups a changed stored synonym took in; restored once it is changed back,
  // as next to it they would merge into it again
  const groupsMergedByUpdates: Relation.IRelation[] = [];
  const otherSynonymGroups = async (entityIds: string[], ownId: string) => {
    const groups = (
      await Promise.all(
        entityIds.map((entityId) => api.getForwardRelations(entityId, RelationEnums.Type.Synonym))
      )
    )
      .flat()
      .filter((group) => group.id !== ownId);
    return unique(groups.map((group) => group.id)).map(
      (groupId) => groups.find((group) => group.id === groupId)!
    );
  };
  let failure: string | null = null;

  for (const entity of toCreate) {
    try {
      await api.createEntity(entity);
    } catch (error) {
      failure = `Failed at entity ${quote(entity.labels[0])}: ${errorMessage(error)}`;
      break;
    }
    createdEntityIds.push(entity.id);
    onProgress(++done, total);
  }

  // appended metaprops may point at the entities created above
  if (!failure) {
    for (const { entity, changes } of toAppend) {
      try {
        await api.updateEntity(entity.id, changes);
      } catch (error) {
        failure = `Failed at appending to ${quote(entity.labels[0])}: ${errorMessage(error)}`;
        break;
      }
      appendedIds.push(entity.id);
      onProgress(++done, total);
    }
  }

  // a stored relation may be edited to point at an entity created above, and
  // an unlinked one makes room for a new relation of a type allowed only once.
  // The server merges a synonym cloud into every other cloud sharing a
  // member, so the unlinks and the edits that take in no new member come
  // first: a member moved between two stored clouds leaves one before it
  // joins the other.
  if (!failure) {
    for (const relation of toDelete) {
      try {
        await api.deleteRelation(relation.id);
      } catch (error) {
        failure = `Failed at unlinking ${describeStored(relation)}: ${errorMessage(error)}`;
        break;
      }
      deletedRelations.push(relation);
      onProgress(++done, total);
    }
  }
  const takesInMember = ({ before, changes }: (typeof toUpdate)[number]) =>
    !!changes.entityIds?.some((entityId) => !before.entityIds.includes(entityId));
  if (!failure) {
    for (const { before, changes } of [
      ...toUpdate.filter((update) => !takesInMember(update)),
      ...toUpdate.filter(takesInMember),
    ]) {
      try {
        const merged =
          before.type === RelationEnums.Type.Synonym && changes.entityIds
            ? await otherSynonymGroups(changes.entityIds, before.id)
            : [];
        await api.updateRelation(before.id, changes);
        groupsMergedByUpdates.push(
          ...merged.filter((group) => !groupsMergedByUpdates.some(({ id }) => id === group.id))
        );
      } catch (error) {
        failure = `Failed at changing ${describeStored(before)}: ${errorMessage(error)}`;
        break;
      }
      updatedRelations.push(before);
      onProgress(++done, total);
    }
  }

  if (!failure) {
    for (const [relationIndex, relation] of plan.relations.entries()) {
      const rule = Relation.RelationRules[relation.type]!;
      const describe = `relation ${relationIndex + 1} (${rule.label} ${relation.entityIds
        .map(labelOf)
        .join(rule.asymmetrical ? " → " : ", ")})`;

      try {
        const groupsToMerge =
          relation.type === RelationEnums.Type.Synonym
            ? await otherSynonymGroups(relation.entityIds, relation.id)
            : [];

        await api.createRelation(relation);

        for (const group of groupsToMerge) {
          if (createdRelationIds.includes(group.id)) {
            mergedAwayRelationIds.add(group.id);
          } else if (!replacedSynonymGroups.some((replaced) => replaced.id === group.id)) {
            replacedSynonymGroups.push(group);
          }
        }
      } catch (error) {
        failure = `Failed at ${describe}: ${errorMessage(error)}`;
        break;
      }
      createdRelationIds.push(relation.id);
      onProgress(++done, total);
    }
  }

  if (!failure) {
    return {
      status: "created",
      entityIds: createdEntityIds,
      appendedIds,
      relationCount: createdRelationIds.length - mergedAwayRelationIds.size,
      updatedRelationCount: updatedRelations.length,
      deletedRelationCount: deletedRelations.length,
    };
  }

  // rollback: relations first, since the server refuses to delete an entity
  // that is still linked to one
  const leftovers: string[] = [];
  const relationsToDelete = createdRelationIds.filter((id) => !mergedAwayRelationIds.has(id));
  for (const relationId of [...relationsToDelete].reverse()) {
    try {
      await api.deleteRelation(relationId);
    } catch (error) {
      leftovers.push(`relation ${relationId}: ${errorMessage(error)}`);
    }
  }

  const restoreGroups = async (groups: Relation.IRelation[]) => {
    for (const group of groups) {
      const groupLabel = `synonym group ${group.entityIds.map(labelOf).join(", ")} (${group.id})`;
      // restoring next to a synonym relation that is still not undone would
      // merge the group into it again
      if (leftovers.length) {
        leftovers.push(`${groupLabel}: not restored`);
        continue;
      }
      try {
        await api.createRelation({ id: group.id, type: group.type, entityIds: group.entityIds });
      } catch (error) {
        leftovers.push(`${groupLabel}: not restored, ${errorMessage(error)}`);
      }
    }
  };
  await restoreGroups(replacedSynonymGroups);

  // the stored relations come back as they were, in the reverse order of
  // their writes so that no cloud takes in a member another still holds, and
  // before the entities a changed one may point at are deleted
  for (const before of [...updatedRelations].reverse()) {
    const { id, ...stored } = before;
    try {
      await api.updateRelation(id, stored);
    } catch (error) {
      leftovers.push(`${describeStored(before)} (${id}): not changed back, ${errorMessage(error)}`);
    }
  }
  await restoreGroups(groupsMergedByUpdates);
  for (const relation of [...deletedRelations].reverse()) {
    try {
      await api.createRelation(relation);
    } catch (error) {
      leftovers.push(
        `${describeStored(relation)} (${relation.id}): not restored, ${errorMessage(error)}`
      );
    }
  }

  // the appended metaprops can point at created entities, so the appends are
  // undone before those are deleted
  // the appends ran in order and stopped at the first failure; undone in
  // reverse, the territories they moved pass back through no loop
  for (const { entity, changes } of toAppend.slice(0, appendedIds.length).reverse()) {
    try {
      await api.updateEntity(entity.id, storedFields(plan.appends[entity.id].stored, changes));
    } catch (error) {
      leftovers.push(
        `appended to ${labelOf(entity.id)} (${entity.id}): not undone, ${errorMessage(error)}`
      );
    }
  }

  if (createdEntityIds.length) {
    let notDeleted: string[];
    try {
      notDeleted = await api.deleteEntities(createdEntityIds);
    } catch {
      notDeleted = createdEntityIds;
    }
    notDeleted.forEach((entityId) => leftovers.push(`entity ${labelOf(entityId)} (${entityId})`));
  }

  if (leftovers.length) {
    return { status: "rollbackFailed", failure, leftovers };
  }
  return {
    status: "rolledBack",
    failure,
    entityCount: createdEntityIds.length,
    revertedAppendIds: appendedIds,
    relationCount: relationsToDelete.length,
    storedRelationCount: updatedRelations.length + deletedRelations.length,
  };
};
