import { EntityEnums, UserEnums } from "@inkvisitor/shared/enums";
import { IEntity } from "@inkvisitor/shared/types";
import { parentTerritoryId, quote } from "./helpers";
import { ImportEntity, ImportIssue } from "./types";

// An Editor may create a territory, but only an Owner or Admin may delete one,
// so the rollback could not undo territories an Editor imported.
const TERRITORY_IMPORT_ROLES = [UserEnums.Role.Owner, UserEnums.Role.Admin];

/**
 * Checks the role and the parent chains of the imported territories, and
 * orders the entities for writing: a territory is saved into its parent, so
 * a parent from the input has to be written before its children. A stored
 * territory that moves is written after the input territories it lands
 * under, so the tree holds no loop between two writes.
 *
 * @param stored the stored territories between the input's parents and the
 * root, through which a moved territory can land in its own branch
 */
export const validateTerritories = (
  entities: ImportEntity[],
  role: UserEnums.Role,
  stored: Map<string, IEntity> = new Map()
): { errors: ImportIssue[]; ordered: ImportEntity[] } => {
  const errors: ImportIssue[] = [];
  const territories = entities.filter(({ entity }) => entity.class === EntityEnums.Class.Territory);

  if (!TERRITORY_IMPORT_ROLES.includes(role)) {
    territories.forEach(({ index, entity }) =>
      errors.push({
        entityIndex: index,
        label: entity.labels[0],
        path: "class",
        message: "only admins can import territories",
      })
    );
  }

  const byId = new Map(entities.map((item) => [item.entity.id, item]));
  // the parent once the import is written: the input's for an input
  // territory, the stored one for any other
  const parentOf = (id: string): string | undefined => {
    const entity = byId.get(id)?.entity ?? stored.get(id);
    return entity ? parentTerritoryId(entity) : undefined;
  };
  const isKnown = (id: string) => byId.has(id) || stored.has(id);

  // a parent chain that returns to where it started never reaches the root;
  // each loop is reported once, from the first member in the input
  const reportedLoopMembers = new Set<string>();
  for (const start of territories) {
    const chain: string[] = [start.entity.id];
    let parentId = parentOf(start.entity.id);
    while (parentId && isKnown(parentId) && !chain.includes(parentId)) {
      chain.push(parentId);
      parentId = parentOf(parentId);
    }
    if (parentId === start.entity.id && !reportedLoopMembers.has(start.entity.id)) {
      chain.forEach((id) => reportedLoopMembers.add(id));
      const labels = [...chain, start.entity.id].map((id) =>
        quote((byId.get(id)?.entity ?? stored.get(id))!.labels[0])
      );
      errors.push({
        entityIndex: start.index,
        label: start.entity.labels[0],
        path: "data.parent.territoryId",
        message: `territory parent loop: ${labels.join(" → ")}`,
      });
    }
  }

  // the closest input territory above, past the stored ones in between
  const inputParentOf = (item: ImportEntity): ImportEntity | undefined => {
    const passed = new Set<string>();
    let parentId = parentTerritoryId(item.entity);
    while (parentId && !byId.has(parentId) && stored.has(parentId) && !passed.has(parentId)) {
      passed.add(parentId);
      parentId = parentOf(parentId);
    }
    return parentId ? byId.get(parentId) : undefined;
  };

  const ordered: ImportEntity[] = [];
  const placed = new Set<string>();
  const place = (item: ImportEntity, visiting: Set<string>) => {
    if (placed.has(item.entity.id) || visiting.has(item.entity.id)) {
      return;
    }
    visiting.add(item.entity.id);
    const parent = inputParentOf(item);
    if (parent) {
      place(parent, visiting);
    }
    placed.add(item.entity.id);
    ordered.push(item);
  };
  entities.forEach((item) => place(item, new Set()));

  return { errors, ordered };
};
