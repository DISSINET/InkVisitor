import { Relation } from "@inkvisitor/shared/types";
import React from "react";
import { count, ReplaceSummary, ReplaceSummaryLine } from "utils/entityImport";
import {
  StyledAppendHeading,
  StyledHint,
  StyledIssueList,
  StyledResult,
} from "./EntityImportModalStyles";
import { REPLACE_NAMES } from "./EntityImportReplaceModes";

interface EntityImportReplaceSummary {
  summary: ReplaceSummary;
  labelOf: (entityId: string) => string;
}

/** What Import does with replace mode on, shown before it writes. */
export const EntityImportReplaceSummary: React.FC<EntityImportReplaceSummary> = ({
  summary,
  labelOf,
}) => {
  const describe = ({ category, keyId = "", entityCount, removed, added }: ReplaceSummaryLine) => {
    // relations by their type, metaprops by theirs, references by their resource
    const what =
      category === "relations"
        ? (Relation.RelationRules[keyId as keyof typeof Relation.RelationRules]?.label ?? keyId)
        : category === "props"
          ? `metaprop "${labelOf(keyId)}"`
          : category === "references"
            ? `references to "${labelOf(keyId)}"`
            : REPLACE_NAMES[category][1];
    return `On ${count(entityCount, "entity", "entities")}, replaces ${what}: ${
      category === "relations" ? "unlinks" : "removes"
    } ${count(removed, ...REPLACE_NAMES[category])}, adds ${added}.`;
  };
  const { lines, otherUnlinks, changes } = summary;
  return (
    <StyledResult>
      <StyledAppendHeading>{"Replace mode is on. Import will:"}</StyledAppendHeading>
      {lines.length > 0 ? (
        <StyledIssueList>
          {lines.map((line) => (
            <li key={`${line.category}:${line.keyId ?? ""}`}>{describe(line)}</li>
          ))}
        </StyledIssueList>
      ) : (
        <p>{"Replace finds no stored item to drop; Import only adds."}</p>
      )}
      {otherUnlinks + changes > 0 && (
        <p>
          {`It also ${[
            otherUnlinks
              ? `unlinks ${count(otherUnlinks, "stored relation", "stored relations")}`
              : "",
            changes ? `changes ${count(changes, "stored relation", "stored relations")}` : "",
          ]
            .filter(Boolean)
            .join(" and ")}, as set in the drafts.`}
        </p>
      )}
      <StyledHint>
        {"Rollback undoes a failed import only, not a finished one; Back returns to the drafts."}
      </StyledHint>
    </StyledResult>
  );
};
