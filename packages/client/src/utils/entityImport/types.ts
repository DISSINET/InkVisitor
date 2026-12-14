import { RelationEnums, UserEnums } from "@inkvisitor/shared/enums";
import { IEntity, Relation } from "@inkvisitor/shared/types";
import { AppendInfo } from "./appendMerge";

/** How many entities one import may hold: 200 for an Owner, 25 for anyone else. */
export const maxImportEntities = (role: UserEnums.Role): number =>
  role === UserEnums.Role.Owner ? 200 : 25;

/**
 * One line of feedback on the input. As an error it blocks the import; as a
 * note it reports what the import changed on its own (a dropped edge, a merged
 * duplicate, an ignored field), so nothing is altered without the user seeing it.
 */
export interface ImportIssue {
  // 1-based position of the entity in the input
  entityIndex?: number;
  label?: string;
  // field path inside the entity, e.g. "props[1].type.entityId"
  path?: string;
  message: string;
  // the draft the issue is about, once the drafts are open
  entityId?: string;
  // the appended draft's stored entity or stored relations changed in the
  // database since the drafts loaded them; see rebaseAppend
  stale?: boolean;
  // where in the input text the JSON broke, as a character offset
  offset?: number;
}

/** A relation as written in the input, with where it was written. */
export interface RawRelation {
  // "relations[0]"
  path: string;
  raw: unknown;
}

/** An entity of the input, filled with defaults and ready to be created. */
export interface ImportEntity {
  // 1-based position in the input
  index: number;
  entity: IEntity;
  // checked by the relation validators
  rawRelations: RawRelation[];
}

/** A relation of the input that passed the shape checks. */
export interface ImportRelationItem {
  ownerIndex: number;
  // where the relation was written inside the owning entity
  path: string;
  relation: Relation.IRelation;
}

/** Read access to the database the validators need. */
export interface ImportDataSource {
  getEntities: (entityIds: string[]) => Promise<IEntity[]>;
  // for asymmetrical types only the relations where the entity is entityIds[0]
  getForwardRelations: (
    entityId: string,
    type: RelationEnums.Type
  ) => Promise<Relation.IRelation[]>;
}

/**
 * What the drafts did to the stored relations of the appended entities: the
 * ones unlinked, and the ones edited, each with the fields that changed.
 */
export interface StoredRelationChanges {
  deleted: Relation.IRelation[];
  updated: { before: Relation.IRelation; changes: Partial<Relation.IRelation> }[];
  // by relation id, the left-out appended draft a relation here belongs to
  // when no appended draft of the import holds it
  leftOutOwners?: Record<string, string>;
}

export interface ImportPlan {
  // creation order: every territory comes after its parent territory
  entities: IEntity[];
  relations: Relation.IRelation[];
  // database entities the input refers to, for showing them in the preview
  existingEntities: Record<string, IEntity>;
  // Values the import made for slots naming a stored Value (see validateImport)
  valueCopyIds: string[];
  // input entities whose id is taken, appended to the stored entity instead
  // of created; in `entities` with what they will hold after the append
  appends: Record<string, AppendInfo>;
  // set by the drafts: their edits to the stored relations of appended entities
  storedRelationChanges?: StoredRelationChanges;
}

export interface ImportValidation {
  errors: ImportIssue[];
  notes: ImportIssue[];
  // set only when there are no errors
  plan: ImportPlan | null;
}
