import { Button, IconWithTooltip } from "components";
import { AttributeButtonGroup } from "components/advanced";
import React from "react";
import { IcoInfo, IcoUndo } from "Theme/icons";
import { ButtonSize } from "types";
import { REPLACE_CATEGORIES, ReplaceCategory } from "utils/entityImport";
import {
  StyledReplaceMode,
  StyledReplaceModes,
  StyledReplaceModesLabel,
} from "./EntityImportModalStyles";

// each list by its name, one of and many of
export const REPLACE_NAMES: Record<ReplaceCategory, [string, string]> = {
  relations: ["relation", "relations"],
  props: ["metaprop", "metaprops"],
  references: ["reference", "references"],
  labels: ["alt label", "alt labels"],
  notes: ["note", "notes"],
};

const REPLACE_HINT =
  "Replace drops a stored item when the import gives another of its kind: relations and metaprops of the same type, references to the same resource. Alt labels and notes are replaced as a whole when the import gives any. Synonyms always append. Import lists what replace drops before it writes.";

interface EntityImportReplaceModes {
  label: string;
  replaces: (category: ReplaceCategory) => boolean;
  onChange: (category: ReplaceCategory, replace: boolean) => void;
  // for one entity: the lists it sets apart from the batch, each with a way back
  ownCategories?: ReplaceCategory[];
  onFollowBatch?: (category: ReplaceCategory) => void;
}

/** Append or replace, for each list an append can replace. */
export const EntityImportReplaceModes: React.FC<EntityImportReplaceModes> = ({
  label,
  replaces,
  onChange,
  ownCategories = [],
  onFollowBatch,
}) => (
  <StyledReplaceModes>
    <StyledReplaceModesLabel>
      {label}
      <IconWithTooltip icon={<IcoInfo />} color="greyer" tooltipLabel={REPLACE_HINT} />
    </StyledReplaceModesLabel>
    {REPLACE_CATEGORIES.map((category) => (
      <StyledReplaceMode key={category}>
        {REPLACE_NAMES[category][1]}
        <AttributeButtonGroup
          noMargin
          options={[false, true].map((replace) => ({
            longValue: replace ? "replace" : "append",
            shortValue: replace ? "replace" : "append",
            selected: replaces(category) === replace,
            onClick: () => onChange(category, replace),
          }))}
        />
        {onFollowBatch && ownCategories.includes(category) && (
          <Button
            icon={<IcoUndo />}
            inverted
            noBorder
            size={ButtonSize.Small}
            tooltipLabel="set for this entity; back to the batch's choice"
            onClick={() => onFollowBatch(category)}
          />
        )}
      </StyledReplaceMode>
    ))}
  </StyledReplaceModes>
);
