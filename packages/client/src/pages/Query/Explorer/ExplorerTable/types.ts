export enum BatchAction {
  open_in_detail = "open_in_detail",
  copy_uuids = "copy_uuids",
  export_tsv = "export_tsv",
  export_json = "export_json",
  add_metaprop = "add_metaprop",
  add_reference = "add_reference",
  add_relation = "add_relation",
  replace_relation = "replace_relation",
  replace_metaprop = "replace_metaprop",
  set_language = "set_language",
  set_pos = "set_pos",
}

export type BatchOption = {
  value: BatchAction;
  label: string;
};

export const batchOptions: BatchOption[] = [
  { value: BatchAction.open_in_detail, label: "open in detail" },
  { value: BatchAction.copy_uuids, label: "copy UUIDs to clipboard" },
  { value: BatchAction.export_tsv, label: "export as tsv" },
  { value: BatchAction.export_json, label: "export as json" },
  { value: BatchAction.add_metaprop, label: "add new metaproperty" },
  { value: BatchAction.add_reference, label: "add new reference" },
  { value: BatchAction.add_relation, label: "add new relation" },
  { value: BatchAction.replace_relation, label: "replace relation" },
  { value: BatchAction.replace_metaprop, label: "replace metaproperty" },
  { value: BatchAction.set_language, label: "set label language" },
  { value: BatchAction.set_pos, label: "set part of speech" },
];

/** Batch actions restricted to the Owner role. */
export const ownerOnlyBatchActions = new Set<BatchAction>([BatchAction.export_json]);

/** Batch actions restricted to Admin and Owner roles. */
export const restrictedBatchActions = new Set<BatchAction>([
  BatchAction.export_tsv,
  BatchAction.add_metaprop,
  BatchAction.add_reference,
  BatchAction.add_relation,
  BatchAction.set_language,
  BatchAction.set_pos,
]);

/** Batch actions offered to Editor, Admin and Owner. */
export const editorBatchActions = new Set<BatchAction>([
  BatchAction.replace_relation,
  BatchAction.replace_metaprop,
]);

export const isBatchActionOffered = (
  action: BatchAction,
  rights: { canBatchEdit: boolean; canBatchReplace: boolean; isOwner: boolean },
): boolean =>
  (rights.isOwner || !ownerOnlyBatchActions.has(action)) &&
  (rights.canBatchEdit ||
    (rights.canBatchReplace && editorBatchActions.has(action)) ||
    !(restrictedBatchActions.has(action) || editorBatchActions.has(action)));

import { Explore } from "@inkvisitor/shared/types/query";

export const narrowColumnTypes = new Set([
  Explore.EExploreColumnType.EST,
  Explore.EExploreColumnType.ELA,
  Explore.EExploreColumnType.EPOS,
  Explore.EExploreColumnType.ELT,
  Explore.EExploreColumnType.ECL,
]);

export const smallColumnTypes = new Set([
  Explore.EExploreColumnType.EUC,
  Explore.EExploreColumnType.ELI,
]);

/**
 * Column types whose width is estimated from cell content (entity tags +
 * optional suggester). Fixed-control columns (status/language/POS dropdowns,
 * user tag, plain text) keep their static widths.
 */
export const contentSizedColumnTypes = new Set([
  Explore.EExploreColumnType.ER,
  Explore.EExploreColumnType.EPV,
  Explore.EExploreColumnType.EPT,
  Explore.EExploreColumnType.EPO,
  Explore.EExploreColumnType.ERR,
  Explore.EExploreColumnType.ERV,
  Explore.EExploreColumnType.EUI,
]);

/**
 * Columns holding a single entity tag whose label carries the most meaning
 * (territory names are long and only distinguishable at their tail), so they get
 * more room than the content estimate would grant them.
 */
export const wideColumnTypes = new Set([Explore.EExploreColumnType.EPRT]);

/**
 * Column types with no write path: their cells stay read-only whatever the
 * column config says, and the new-column panel omits the editable option.
 */
export const readOnlyColumnTypes = new Set([
  Explore.EExploreColumnType.EPRT,
  // an entity's class is fixed at creation
  Explore.EExploreColumnType.ECL,
  // territories are derived from the statements using the entity, so there is
  // nothing on the entity itself to write back to
  Explore.EExploreColumnType.EUI,
  // the props belong to the origin entities, not to the row
  Explore.EExploreColumnType.EPO,
]);

/**
 * Whether a column has no write path, by type or by params: an inverse relation
 * column lists relations owned by the other entity, so its cells stay read-only.
 */
export const isReadOnlyColumn = (
  column: Pick<Explore.IExploreColumn, "type" | "params">,
): boolean =>
  readOnlyColumnTypes.has(column.type) ||
  (column.type === Explore.EExploreColumnType.ER &&
    !!(column.params as Explore.IExploreColumnParamsER).inverse);

