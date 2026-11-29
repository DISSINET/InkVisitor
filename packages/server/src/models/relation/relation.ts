import { determineOrder, IDbModel } from "@models/common";
import { Conn, WriteResult, storage } from "@service/storage";
import {
  IEntity,
  IStatement,
  ITerritory,
  Relation as RelationTypes,
  AuditScope,
} from "@inkvisitor/shared/types";
import { EntityEnums, RelationEnums, UserEnums } from "@inkvisitor/shared/enums";
import { EnumValidators } from "@inkvisitor/shared/enums";
import {
  InternalServerError,
  ModelNotValidError,
  RelationAsymetricalPathExist,
  RelationPathExist,
} from "@inkvisitor/shared/types/errors";
import User from "@models/user/user";
import { IRequest } from "../../custom_typings/request";
import { nonenumerable } from "@common/decorators";
import Entity from "@models/entity/entity";
import Audit from "@models/audit/audit";
import { EventType } from "@inkvisitor/shared/types/stats";
import Path from "./path";
import { chunksOf, writtenIds } from "@models/batch-write";
import { findEntityById } from "@service/shorthands";

/**
 * Data beforeSave needs about a relation type as a whole: every relation of the
 * type, for the duplicate check, and the path graph built from them, for the
 * asymmetrical cycle check.
 *
 * Collecting it means a full table scan (Relation.getByType is an unindexed
 * filter), so a caller saving many relations of one type builds the context
 * once and hands it to each beforeSave. The context is mutable and must be kept
 * current with registerSavedRelation as relations are saved - the checks are
 * only as accurate as its contents.
 */
export interface RelationSaveContext {
  type: RelationEnums.Type;
  relationsOfType: IRelationModel[];
  /** Only built for asymmetrical types - the others never consult a path. */
  path: Path | null;
}

export interface IRelationModel extends RelationTypes.IRelation, IDbModel {
  beforeSave(request: IRequest, context?: RelationSaveContext): Promise<void>;
  afterSave(request: IRequest): Promise<void>;
}

export default class Relation implements IRelationModel {
  static table = "relations";

  id: string;
  type: RelationEnums.Type;
  entityIds: string[];
  order?: number;

  @nonenumerable
  entities?: IEntity[]; // holds preloaded entities for validity checks

  @nonenumerable
  // transient marker set by save()/update() so afterSave() knows which audit
  // event to emit; non-enumerable so it is never persisted into the row
  _auditEventType?: EventType;

  constructor(data: Partial<RelationTypes.IRelation>) {
    this.id = data.id || "";
    this.type = data.type as RelationEnums.Type;
    this.entityIds = data.entityIds || [];
    this.order = data.order;
  }

  /**
   * Getter for preloaded entity - either returns the entity or fails with InternalServerError
   * @param entityId
   * @returns
   */
  getPreloadedEntity(entityId: string): IEntity {
    const loadedEntity = this.entities?.find((e) => e.id === entityId);
    if (!loadedEntity) {
      throw new InternalServerError(
        "",
        "cannot retrieve entity - not preloaded"
      );
    }

    return loadedEntity;
  }

  /**
   * Shorthand for testing if entity linked to this relation if of required class.
   * Throws an InternalServerError in case the entity is not preloaded - entities should be already loaded before calling this method
   * @param entityId
   * @param acceptableClasses
   */
  hasEntityCorrectClass(
    entityId: string,
    acceptableClass: EntityEnums.Class
  ): boolean {
    return acceptableClass === this.getPreloadedEntity(entityId).class;
  }

  /**
   * Tests if all entities have the same class, by utilizing hasEntityCorrectClass method.
   * Throws error if some entity is not preloaded.
   * @param entityIds
   * @returns
   */
  areEntitiesSameClass(): boolean {
    if (!this.entityIds.length) {
      return true;
    }

    const firstEntity = this.entities?.find((e) => e.id === this.entityIds[0]);

    for (const id of this.entityIds) {
      if (
        !this.hasEntityCorrectClass(
          id,
          firstEntity ? firstEntity.class : ("" as EntityEnums.Class)
        )
      ) {
        return false;
      }
    }

    return true;
  }

  /**
   * tests if entities data are acceptable, for now tests only if entities are not templates
   * @returns
   */
  validateEntitiesData(): Error | null {
    for (const i in this.entityIds) {
      const loadedEntity = this.getPreloadedEntity(this.entityIds[i]);
      if (loadedEntity.isTemplate) {
        return new ModelNotValidError(
          `Entity ${loadedEntity.id} must not be a template`
        );
      }
    }

    return null;
  }

  /**
   * validateEntities checks if entities can be used in the relation
   * @returns
   */
  validateEntities(): Error | null {
    const entityNotAllowedError = this.validateEntitiesData();
    if (entityNotAllowedError) {
      return entityNotAllowedError;
    }

    const rules = RelationTypes.RelationRules[this.type];
    if (!rules) {
      return new InternalServerError(
        `Missing rules for relation type '${this.type}'`
      );
    }

    let patternFound = false;

    if (rules?.disabledEntities) {
      for (const i in this.entityIds) {
        for (const disallowedClass of rules.disabledEntities) {
          if (this.hasEntityCorrectClass(this.entityIds[i], disallowedClass)) {
            return new ModelNotValidError("Not allowed entity-class pattern");
          }
        }
      }
    }

    if (rules?.allowedEntitiesPattern.length === 0) {
      return null;
    }

    for (const pattern of rules.allowedEntitiesPattern) {
      if (!rules.cloudType && pattern.length !== this.entityIds.length) {
        return new ModelNotValidError(
          `Pattern requires '${pattern.length}' entities`
        );
      }

      for (const i in this.entityIds) {
        // cloud type has always
        const wantedClass = rules.cloudType ? pattern[0] : pattern[i];

        patternFound = this.hasEntityCorrectClass(
          this.entityIds[i],
          wantedClass
        );
        if (!patternFound) {
          // pattern cannot be accepted any further - continue with another pattern
          break;
        }
      }

      if (patternFound) {
        // pattern acceptable and no more entities to check
        break;
      }
    }

    if (!patternFound) {
      return new ModelNotValidError("Not allowed entity-class pattern");
    }

    return null;
  }

  /**
   * Use this method for doing asynchronous operation/checks before the save operation
   * @param request
   */
  async beforeSave(
    request: IRequest,
    context?: RelationSaveContext
  ): Promise<void> {
    // a context is only usable for the type it was built for
    const sharedContext = context?.type === this.type ? context : undefined;

    // check for already existing relations with same ids
    const relationByType =
      sharedContext?.relationsOfType ??
      (await Relation.getByType(request.db.connection, this.type));
    relationByType.filter(rel => rel.id !== this.id).forEach((rel) => {
      if (this.type === RelationEnums.Type.Synonym) {
        // For SYN check if both arrays have the same length and contain the same elements
        if (
          this.entityIds.length === rel.entityIds.length &&
          this.entityIds.every((id) => rel.entityIds.includes(id))
        ) {
          throw new RelationPathExist();
        }
      } else {
        // For all other relation types, check the first two entityIds
        if (
          rel.entityIds[0] === this.entityIds[0] &&
          rel.entityIds[1] === this.entityIds[1]
        ) {
          throw new RelationPathExist();
        }
      }
    });

    if (RelationTypes.RelationRules[this.type]?.asymmetrical) {
      let pathHelper = sharedContext?.path;
      if (!pathHelper) {
        pathHelper = new Path(this.type);
        await pathHelper.build(
          await Relation.getByType(request.db.connection, this.type)
        );
      }
      if (pathHelper.pathExists(this.entityIds[1], this.entityIds[0])) {
        // default message for asymetrical path err
        let message = RelationAsymetricalPathExist.message;

        // custom message if superclass
        if (this.type === RelationEnums.Type.Superclass) {
          const entity = await findEntityById(
            request.db.connection,
            this.entityIds[1]
          );
          message = `'${entity.labels[0]}', that you attempted to use as superclass, is set as a subclass. Relation not created.`;
        }

        throw new RelationAsymetricalPathExist(message);
      }
    }

    if (!this.entities || this.entities.length !== this.entityIds.length) {
      this.entities = await Entity.findEntitiesByIds(
        request.db.connection,
        this.entityIds
      );

      if (this.entities.length !== this.entityIds.length) {
        throw new ModelNotValidError("At least one entity does not exist");
      }
    }

    const err = this.validateEntities();
    if (err) {
      throw err;
    }

    if (typeof this.order === "number") {
      const siblings = await this.getSiblings(request.db.connection);
      const mapped = siblings.reduce((acc, cur) => {
        if (cur.order !== undefined) {
          acc[cur.order] = true;
        }
        return acc;
      }, {} as Record<number, unknown>);
      this.order = determineOrder(this.order, mapped);
    }
  }

  /**
   * Use this method for doing asynchronous operation/checks after the save operation.
   * Emits the relation audit (create or edit) marked by save()/update().
   * @param request
   */
  async afterSave(request: IRequest): Promise<void> {
    if (this._auditEventType && this.id) {
      await Audit.createNew(
        request,
        AuditScope.Relation,
        this.id,
        this.auditSnapshot(),
        this._auditEventType
      );
      this._auditEventType = undefined;
    }
  }

  /**
   * Emits the relation deletion audit. Called after the relation is removed,
   * from the delete route.
   * @param request
   */
  async afterDelete(request: IRequest): Promise<void> {
    if (this.id) {
      await Audit.createNew(
        request,
        AuditScope.Relation,
        this.id,
        this.auditSnapshot(),
        EventType.RELATION_DELETE
      );
    }
  }

  /**
   * Snapshot of the relation data stored in the audit `changes` blob.
   * @returns plain object snapshot
   */
  auditSnapshot(): object {
    return {
      id: this.id,
      type: this.type,
      entityIds: this.entityIds,
      order: this.order,
    };
  }

  /**
   * returns list of relations with the same main entityId (minus this entity)
   * @param db database connection
   * @returns  list of relations
   */
  async getSiblings(db: Conn): Promise<RelationTypes.IRelation[]> {
    const childs = await Relation.findForEntities(
      db,
      [this.entityIds[0]],
      this.type
    );
    return childs.filter((ch) => ch.id !== this.id);
  }

  /**
   * Stores the relation in the db
   * @param db db connection
   * @returns Promise<boolean> to indicate result of the operation
   */
  async save(db: Conn | undefined): Promise<boolean> {
    // mark for the create audit emitted in afterSave (excluded from the insert
    // below since _auditEventType is non-enumerable)
    this._auditEventType = EventType.RELATION_CREATE;

    const result = await storage.relations.insert(db as Conn, {
      ...this,
      id: this.id || undefined,
    });

    if (result.generated_keys) {
      this.id = result.generated_keys[0];
    }

    return result.inserted === 1;
  }

  /**
   * Updates data for relation entry identified by model's id
   * @param db
   * @param updateData
   * @returns
   */
  async update(
    db: Conn | undefined,
    updateData: Record<string, unknown>
  ): Promise<WriteResult> {
    // mark for the edit audit emitted in afterSave
    this._auditEventType = EventType.RELATION_EDIT;

    return storage.relations.update(db as Conn, this.id, updateData);
  }

  /**
   * Deletes the relation entry identified by model's id.
   * Throws an error if the id is empty.
   * @param db
   * @param updateData
   * @returns
   */
  async delete(db: Conn): Promise<WriteResult> {
    if (!this.id) {
      throw new InternalServerError(
        "delete called on relation with undefined id"
      );
    }

    return storage.relations.delete(db, this.id);
  }

  /**
   * Test validity of the model
   * @returns
   */
  isValid(): boolean {
    const rules = RelationTypes.RelationRules[this.type];

    if (!rules) {
      throw new InternalServerError(
        `Missing rules for relation type '${this.type}'`
      );
    }

    // id must be string or undefined
    if (typeof this.id !== "string" && this.id !== undefined) {
      return false;
    }

    // default test for relation type
    if (!EnumValidators.IsValidRelationType(this.type)) {
      return false;
    }

    // entityIds must be [] with at least 2 strings
    if (
      this.entityIds === undefined ||
      this.entityIds.constructor.name !== "Array" ||
      this.entityIds.length < 2 ||
      !this.entityIds.reduce((acc, eId) => acc && typeof eId === "string", true)
    ) {
      return false;
    }

    if (rules.order && typeof this.order !== "number") {
      throw new ModelNotValidError(
        `Order must be a number for relation type '${this.type}'`
      );
    }

    return true;
  }

  /**
   * Predicate for testing if the current user can view the relation entry
   * @param user
   * @returns
   */
  canBeViewedByUser(user: User): boolean {
    return true;
  }

  /**
   * Predicate shared by the create/edit/delete checks. A relation attached to a
   * Statement or a Territory shows up on it, so writing the relation is a write
   * to that entity and answers to the tree right guarding it - the Territory
   * holding the Statement, or the Territory itself. Entities of other classes
   * are not tied to the tree and carry no such restriction.
   *
   * The Territory right can only be read from a loaded entity, so the caller has
   * to preload `entities` before asking; an unloaded relation is refused.
   * @param user
   * @returns
   */
  private isWritableByUser(user: User): boolean {
    if (user.role === UserEnums.Role.Viewer) {
      return false;
    }

    if (!this.entities || this.entities.length !== this.entityIds.length) {
      return false;
    }

    // both classes reach treeCache -> territory -> entity, and entity.ts reaches
    // this module back through shorthands; loading them here rather than at the
    // top keeps Territory from extending an undefined Entity
    const {
      default: Statement,
    } = require("@models/statement/statement") as typeof import("@models/statement/statement");
    const {
      default: Territory,
    } = require("@models/territory/territory") as typeof import("@models/territory/territory");

    return this.entities.every((entity) => {
      switch (entity.class) {
        case EntityEnums.Class.Statement:
          return new Statement(entity as IStatement).canBeEditedByUser(user);
        case EntityEnums.Class.Territory:
          return new Territory(entity as ITerritory).canBeEditedByUser(user);
        default:
          return true;
      }
    });
  }

  /**
   * Predicate for testing if the current user can create the relation
   * @param user
   * @returns
   */
  canBeCreatedByUser(user: User): boolean {
    return this.isWritableByUser(user);
  }

  /**
   * Predicate for testing if the current user can edit the relation entry
   * @param user
   * @returns
   */
  canBeEditedByUser(user: User): boolean {
    return this.isWritableByUser(user);
  }

  /**
   * Predicate for testing if the current user can delete the relation entry
   * @param user
   * @returns
   */
  canBeDeletedByUser(user: User): boolean {
    return this.isWritableByUser(user);
  }

  /**
   * Searched for relation by id
   * @param req
   * @param id
   * @returns relation model or null if not found
   */
  static async getById(req: IRequest, id: string): Promise<Relation | null> {
    const data = await storage.relations.get(req.db.connection, id);

    return data ? new Relation(data) : null;
  }

  static async getByType<T extends RelationTypes.IRelation>(
    db: Conn,
    relType: RelationEnums.Type
  ): Promise<T[]> {
    return (await storage.relations.byType(db, relType)) as T[];
  }

  /**
   * Loads the per-type data beforeSave needs, once, for a caller that is about
   * to create many relations of the same type. See RelationSaveContext.
   */
  static async buildSaveContext(
    db: Conn,
    relType: RelationEnums.Type
  ): Promise<RelationSaveContext> {
    const relationsOfType = await Relation.getByType<IRelationModel>(db, relType);

    let path: Path | null = null;
    if (RelationTypes.RelationRules[relType]?.asymmetrical) {
      path = new Path(relType);
      await path.build(relationsOfType);
    }

    return { type: relType, relationsOfType, path };
  }

  /**
   * Folds a just-saved relation into a shared context, so the duplicate and
   * cycle checks of later saves account for it.
   */
  static registerSavedRelation(
    context: RelationSaveContext,
    relation: IRelationModel
  ): void {
    if (context.type !== relation.type) {
      return;
    }
    context.relationsOfType.push(relation);
    context.path?.addEntry(relation);
  }

  /**
   * searches for relations with specific entity ids and returns both relation ids and connected entity ids
   * @param db Conn
   * @param entityIds string[]
   * @param relType RelationEnums.Type?
   * @returns promise with both entity/relation ids
   */
  static async getLinkedForEntities(
    db: Conn,
    entityIds: string[],
    relType?: RelationEnums.Type
  ): Promise<[string[], string[]]> {
    const linkedRelations = await Relation.findForEntities(
      db,
      entityIds,
      relType
    );
    let linkedEntitiyIds: string[], linkedRelationIds: string[];

    if (linkedRelations && linkedRelations.length) {
      linkedEntitiyIds = Array.from(
        new Set(
          linkedRelations.reduce<string[]>((acc, r) => {
            acc = acc.concat(r.entityIds);
            return acc;
          }, [])
        )
      ).filter((id) => entityIds.indexOf(id) === -1);
      linkedRelationIds = Array.from(new Set(linkedRelations.map((r) => r.id)));
    } else {
      linkedEntitiyIds = [];
      linkedRelationIds = [];
    }

    return [linkedEntitiyIds, linkedRelationIds];
  }

  /**
   * Searches for relations assigned for multiple entity ids, filtered by optional relation type
   * @param db
   * @param entityId array of entity ids
   * @param relType
   * @param position - position in entityIds
   * @returns array of relation interfaces
   */
  static async findForEntities<T extends RelationTypes.IRelation>(
    db: Conn,
    entityIds: string[],
    relType?: RelationEnums.Type,
    position?: number
  ): Promise<T[]> {
    const items = (await storage.relations.forEntities(db, entityIds, relType)) as T[];

    if (position !== undefined) {
      // a set: a subclass tree can ask for thousands of ids at once
      const asked = new Set(entityIds);
      return items.filter((d) => asked.has(d.entityIds[position]));
    }
    return items;
  }

  /**
   * Searches for relations linked to a single entity in the forward direction only.
   * For asymmetrical relations "forward" means the entity occupies entityIds[0]
   * (the subject/source side) - inverse relations, where the entity is the target
   * (entityIds[1], e.g. the superclass/category), are excluded. Symmetrical
   * relations have no fixed direction and are always returned regardless of position.
   * @param db
   * @param entityId
   * @param relType optional relation type filter
   * @returns array of relation interfaces
   */
  static async findForwardForEntity<T extends RelationTypes.IRelation>(
    db: Conn,
    entityId: string,
    relType?: RelationEnums.Type
  ): Promise<T[]> {
    const relations = await Relation.findForEntities<T>(db, [entityId], relType);

    return relations.filter((relation) => Relation.isInDirection(relation, entityId, false));
  }

  /**
   * Searches for relations linked to a single entity in the inverse direction only.
   * For asymmetrical relations "inverse" means the entity occupies entityIds[1]
   * (the target side, e.g. the superclass/category), so the other member is its
   * subclass/instance. Symmetrical relations have no fixed direction and are
   * always returned regardless of position.
   * @param db
   * @param entityId
   * @param relType optional relation type filter
   * @returns array of relation interfaces
   */
  static async findInverseForEntity<T extends RelationTypes.IRelation>(
    db: Conn,
    entityId: string,
    relType?: RelationEnums.Type
  ): Promise<T[]> {
    const relations = await Relation.findForEntities<T>(db, [entityId], relType);

    return relations.filter((relation) => Relation.isInDirection(relation, entityId, true));
  }

  /**
   * true when `relation`, which holds `entityId`, runs in the asked direction from it: forward
   * when an asymmetrical relation has the entity at entityIds[0], inverse at entityIds[1]; a
   * symmetrical relation runs both ways
   */
  static isInDirection(relation: RelationTypes.IRelation, entityId: string, inverse: boolean): boolean {
    if (!RelationTypes.RelationRules[relation.type]?.asymmetrical) {
      return true;
    }
    return relation.entityIds.indexOf(entityId) === (inverse ? 1 : 0);
  }

  /**
   * Retrieves all relation entries filtered by basic parameters like type
   * @param db
   * @param relType
   * @returns array of relation interfaces
   */
  static async getAll(
    req: IRequest,
    relType?: RelationEnums.Type
  ): Promise<RelationTypes.IRelation[]> {
    return storage.relations.byType(req.db.connection, relType);
  }

  static async copyMany(
    request: IRequest,
    relations: Relation[],
    originalEntityId: string,
    targetEntityId: string
  ): Promise<number> {
    let relationsCopied = 0;

    for (const relation of relations) {
      // replace original entity id with cloned id
      relation.entityIds = relation.entityIds.map((id) =>
        id === originalEntityId ? targetEntityId : id
      );
      // remove original relation id - should be created anew
      relation.id = "";

      try {
        await relation.beforeSave(request);
        await relation.save(request.db.connection);
        await relation.afterSave(request);
        console.log("relation copied", relation.entityIds);
        relationsCopied++;
      } catch (e) {
        console.log("[Relation.copyMany]: failed to copy relation", e);
      }
    }

    return relationsCopied;
  }
  /**
   * Removes multiple relation entries in one bulk delete and writes one
   * deletion audit per relation the delete reports as removed, from the
   * snapshot the delete returns.
   * @param request
   * @param ids
   * @returns
   */
  static async deleteMany(
    request: IRequest,
    ids: string[]
  ): Promise<WriteResult> {
    // Delete first and emit a deletion audit only for the rows actually removed
    // (returnChanges carries their pre-delete snapshot). This mirrors the single
    // DELETE route (delete -> audit on success), so a failing delete can never
    // leave RELATION_DELETE audits for relations that still exist.
    const result = await storage.relations.deleteMany(request.db.connection, ids, {
      returnChanges: true,
    });

    const entries: { modelId: string; changes: object }[] = [];
    for (const { old_val } of result.changes || []) {
      if (old_val) {
        entries.push({
          modelId: old_val.id,
          changes: new Relation(old_val).auditSnapshot(),
        });
      }
    }
    await Audit.createMany(
      request,
      AuditScope.Relation,
      entries,
      EventType.RELATION_DELETE
    );

    return result;
  }

  /**
   * Inserts relations that already carry their ids and writes one create audit
   * per relation written. A chunk the database refuses as a whole is reported
   * as failed, not thrown.
   * @param request
   * @param relations
   * @returns ids written and ids not written
   */
  static async insertMany(
    request: IRequest,
    relations: RelationTypes.IRelation[]
  ): Promise<{ written: string[]; failed: string[] }> {
    const written = new Set<string>();
    for (const chunk of chunksOf(relations)) {
      try {
        const result = await storage.relations.insert(
          request.db.connection,
          chunk,
          { returnChanges: true }
        );
        writtenIds(result).forEach((id) => written.add(id));
      } catch (e) {
        // any error of the insert (a dropped connection, a released handle)
        // leaves the whole chunk unwritten; the caller reports those rows as
        // failed
        console.error("[Relation.insertMany]: inserting a chunk failed", e);
      }
    }

    const writtenRelations = relations.filter(({ id }) => written.has(id));
    await Audit.createMany(
      request,
      AuditScope.Relation,
      writtenRelations.map((r) => ({
        modelId: r.id,
        changes: new Relation(r).auditSnapshot(),
      })),
      EventType.RELATION_CREATE
    );

    return {
      written: writtenRelations.map(({ id }) => id),
      failed: relations.filter(({ id }) => !written.has(id)).map(({ id }) => id),
    };
  }
}
