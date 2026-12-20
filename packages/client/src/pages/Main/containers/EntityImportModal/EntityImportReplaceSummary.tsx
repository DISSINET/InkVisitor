import { Relation } from "@inkvisitor/shared/types";
import React from "react";
import { count, ReplaceSummary, ReplaceSummaryLine } from "utils/entityImport";
import {
  StyledAppendHeading,
  StyledHint,
  StyledIssueList,
  StyledIssueSection,
  StyledResult,
} from "./EntityImportModalStyles";
import { REPLACE_NAMES } from "./EntityImportReplaceModes";

// what each mode does, above its lines
const MODE_HEADINGS: Record<ReplaceSummaryLine["mode"], string> = {
  update: "Update: the JSON's items take the place of stored ones of the same type or resource.",
  replace: "Replace: stored items the JSON leaves out go.",
};

interface EntityImportReplaceSummary {
  summary: ReplaceSummary;
  labelOf: (entityId: string) => string;
}

/** What Import does with a list set to update or replace, shown before it writes. */
export const EntityImportReplaceSummary: React.FC<EntityImportReplaceSummary> = ({
  summary,
  labelOf,
}) => {
  const describe = ({
    mode,
    category,
    keyId = "",
    entityCount,
    removed,
    added,
  }: ReplaceSummaryLine) => {
    // relations by their type, metaprops by theirs, references by their resource
    const what =
      category === "relations"
        ? (Relation.RelationRules[keyId as keyof typeof Relation.RelationRules]?.label ?? keyId)
        : category === "props"
          ? `metaprop "${labelOf(keyId)}"`
          : category === "references"
            ? `references to "${labelOf(keyId)}"`
            : REPLACE_NAMES[category][1];
    return `On ${count(entityCount, "entity", "entities")}, ${mode}s ${what}: ${
      category === "relations" ? "unlinks" : "removes"
    } ${count(removed, ...REPLACE_NAMES[category])}, adds ${added}.`;
  };
  const { lines, otherUnlinks, changes } = summary;
  return (
    <StyledResult>
      <StyledAppendHeading>{"What Import drops from the stored entities:"}</StyledAppendHeading>
      {lines.length > 0 ? (
        (["update", "replace"] as const).map((mode) => {
          const modeLines = lines.filter((line) => line.mode === mode);
          return (
            modeLines.length > 0 && (
              <StyledIssueSection key={mode}>
                <p>{MODE_HEADINGS[mode]}</p>
                <StyledIssueList>
                  {modeLines.map((line) => (
                    <li key={`${line.category}:${line.keyId ?? ""}`}>{describe(line)}</li>
                  ))}
                </StyledIssueList>
              </StyledIssueSection>
            )
          );
        })
      ) : (
        <p>{"Nothing; update and replace find no stored item to drop, so Import only adds."}</p>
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
