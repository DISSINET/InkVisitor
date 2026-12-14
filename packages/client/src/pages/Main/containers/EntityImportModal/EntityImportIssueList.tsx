import React, { useState } from "react";
import { formatIssue, ImportIssue } from "utils/entityImport";
import { EntityDetailExpandIcon } from "../EntityDetailBox/EntityDetail/EntityDetailExpandIcon/EntityDetailExpandIcon";
import {
  StyledIssue,
  StyledIssueLink,
  StyledIssueList,
  StyledIssueSection,
  StyledIssueTitle,
  StyledIssueToggle,
} from "./EntityImportModalStyles";

interface EntityImportIssueList {
  title: string;
  issues: ImportIssue[];
  isError?: boolean;
  // the title, with the count, opens and closes the list
  collapsible?: boolean;
  // given, the list is open or closed together with others
  isExpanded?: boolean;
  onToggle?: () => void;
  // given, an issue about one draft opens that draft
  onSelectEntity?: (entityId: string) => void;
  // given, an issue with a place in the input text jumps to it
  onSelectOffset?: (offset: number) => void;
}

export const EntityImportIssueList: React.FC<EntityImportIssueList> = ({
  title,
  issues,
  isError = false,
  collapsible = false,
  isExpanded: isExpandedProp,
  onToggle,
  onSelectEntity,
  onSelectOffset,
}) => {
  const [isExpandedOwn, setIsExpanded] = useState(true);
  const isExpanded = isExpandedProp ?? isExpandedOwn;

  if (!issues.length) {
    return null;
  }

  return (
    <StyledIssueSection>
      {collapsible ? (
        <StyledIssueToggle
          type="button"
          onClick={onToggle ?? (() => setIsExpanded((expanded) => !expanded))}
        >
          <EntityDetailExpandIcon isExpanded={isExpanded} />
          <StyledIssueTitle $error={isError}>{`${title} (${issues.length})`}</StyledIssueTitle>
        </StyledIssueToggle>
      ) : (
        <StyledIssueTitle $error={isError}>{title}</StyledIssueTitle>
      )}
      {isExpanded && (
        <StyledIssueList>
          {issues.map((issue, issueIndex) => (
            <StyledIssue key={issueIndex} $error={isError}>
              {issue.entityId && onSelectEntity ? (
                <StyledIssueLink
                  type="button"
                  onClick={() => onSelectEntity(issue.entityId!)}
                >
                  {formatIssue(issue)}
                </StyledIssueLink>
              ) : issue.offset !== undefined && onSelectOffset ? (
                <StyledIssueLink type="button" onClick={() => onSelectOffset(issue.offset!)}>
                  {formatIssue(issue)}
                </StyledIssueLink>
              ) : (
                formatIssue(issue)
              )}
            </StyledIssue>
          ))}
        </StyledIssueList>
      )}
    </StyledIssueSection>
  );
};
