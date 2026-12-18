import { EntityEnums } from "@inkvisitor/shared/enums";
import { labelPattern, prepareLabel } from "../../../common/searchLabel";
import { TABLE } from "../names";
import { SearchFilters } from "../types";
import { Params, arr, ident } from "./sql";

/**
 * true when one of the row's labels matches prepareLabel's parts; `labels` names the column,
 * qualified (t.labels) inside a subquery over another entity.
 * The pattern of several words takes PostgreSQL many times longer per label than that of one
 * word, so a label is tested for the longest word first. The word's pattern is a piece of the
 * full one, so every label the full one matches passes it.
 */
export const labelMatch = (
  p: Params,
  [label, left, right]: [string, string, string],
  labels = "labels"
): string => {
  const words = label.split(" ").filter(Boolean);
  const tests = [labelPattern(label, left, right)];
  if (words.length > 1) {
    const longest = words.reduce((a, b) => (b.length > a.length ? b : a));
    tests.unshift(labelPattern(longest, "", ""));
  }
  const matches = tests.map((pattern) => `l ~ ${p.add(pattern)}`).join(" AND ");
  return `EXISTS (SELECT 1 FROM unnest(${labels}) l WHERE ${matches})`;
};

/**
 * WHERE clauses of the entity search, in the order fromFilters in
 * ../rethink/search.ts applies them. `seedIds` restricts the scan before any
 * filter, like the ReQL getAll seed.
 */
export function searchWhere(filters: SearchFilters, seedIds: string[] | undefined, p: Params): string {
  const where: string[] = [];
  if (seedIds) {
    where.push(`id = ANY(${p.add(seedIds)}::text[])`);
  }
  if (filters.class) {
    where.push(`class = ${p.add(filters.class)}`);
  }
  if (filters.status) {
    where.push(`status = ${p.add(filters.status)}`);
  }
  if (filters.usedTemplate) {
    where.push(`used_template = ${p.add(filters.usedTemplate)}`);
  }
  if (filters.language !== undefined) {
    where.push(`language = ${p.add(filters.language)}`);
  }
  if (filters.onlyTemplates) {
    where.push("is_template");
  }
  if (filters.resourceHasDocument) {
    // an unqualified `doc` inside a subquery over documents would bind to d.doc,
    // so the document id is compared through IN on the outer row
    where.push(
      `class = '${EntityEnums.Class.Resource}' AND coalesce(document_id, '') <> '' ` +
        `AND document_id IN (SELECT d.id FROM ${ident(TABLE.documents)} d)`
    );
  }
  if (filters.excluded) {
    where.push(`NOT (class = ANY(${p.add(filters.excluded)}::text[]))`);
  }
  if (filters.label) {
    where.push(labelMatch(p, prepareLabel(filters.label)));
  }
  if (filters.labelOrId) {
    // the id is a prefix of the literal input, without the wildcard the client appends
    const idPrefix = filters.labelOrId.replace(/\*$/, "");
    where.push(
      `(${labelMatch(p, prepareLabel(filters.labelOrId))} OR starts_with(id, ${p.add(idPrefix)}))`
    );
  }
  if (filters.entityIds) {
    where.push(`id = ANY(${p.add(filters.entityIds)}::text[])`);
  }
  if (filters.haveReferenceTo) {
    // the column holds resource and value ids both, so the document decides the side
    const ref = p.add(filters.haveReferenceTo);
    where.push(
      `(reference_entity_ids && ARRAY[${ref}]::text[] AND EXISTS (SELECT 1 FROM jsonb_array_elements(${arr("doc->'references'")}) ref WHERE ref->>'resource' = ${ref}))`
    );
  }
  return where.length ? where.join(" AND ") : "TRUE";
}
